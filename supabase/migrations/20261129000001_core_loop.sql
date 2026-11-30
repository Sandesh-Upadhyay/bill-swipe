-- =============================================================================
-- BillSwipe v2.0 · Phase 3 · Migration 6: the core loop
--
-- Submit → verify → discover → swipe/save/pledge → notify, on real data.
--
--   1. Profile email preference
--   2. user_blocks + interaction helper (blocked users never see or touch each other's requests)
--   3. Rate limits (requests, documents, reports, pledges, blocks)
--   4. Duplicate detection (open-duplicate requests, same document hash on other requests)
--   5. request_decisions: append-only record of every approve / reject / request-info, with reasons
--   6. Notifications: kinds, idempotency keys, email outbox with retries and delivery status
--   7. Pledges: honest, simulated support stages (committed → payment pending; "paid" impossible)
--   8. Discovery and dashboard read functions with a safe, document-free projection
--   9. Admin helpers: audited document preview, risk signals, user directory, report outcomes
--
-- Conventions follow migrations 2–3: SECURITY DEFINER + search_path = '', actor = auth.uid(),
-- explicit grants per object, RLS on every table, one policy per operation.
-- No enum is altered here (a new enum value can't be used in the same transaction).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Shared: generic append-only guard for history tables
-- ---------------------------------------------------------------------------
create or replace function public.prevent_history_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end;
$$;

-- Rate-limit errors use SQLSTATE 54000 (program_limit_exceeded); the app shows the message.

-- ---------------------------------------------------------------------------
-- 1. Profile: email notification preference (user-editable)
-- ---------------------------------------------------------------------------
alter table public.profiles add column email_notifications boolean not null default true;
comment on column public.profiles.email_notifications is 'When false, notification emails are skipped (in-app notifications still appear).';
grant select (email_notifications) on public.profiles to authenticated;
grant update (email_notifications) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- 2. user_blocks
-- ---------------------------------------------------------------------------
create table public.user_blocks (
  id uuid primary key default gen_random_uuid(),
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint user_blocks_not_self check (blocker_id <> blocked_id),
  constraint user_blocks_unique unique (blocker_id, blocked_id)
);
comment on table public.user_blocks is 'A block hides each user''s requests from the other and stops interactions in both directions.';
create index user_blocks_blocked_idx on public.user_blocks (blocked_id);

-- True when either user has blocked the other.
create or replace function public.is_blocked_between(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_a and b.blocked_id = p_b)
       or (b.blocker_id = p_b and b.blocked_id = p_a)
  );
$$;

-- Whether the signed-in user may swipe, save or pledge on a request:
-- it's discoverable, not their own, and neither side has blocked the other.
create or replace function public.can_interact_with_request(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
    and public.is_request_discoverable(p_request_id)
    and exists (
      select 1 from public.bill_requests r
      where r.id = p_request_id
        and r.requester_id <> (select auth.uid())
        and not public.is_blocked_between(r.requester_id, (select auth.uid()))
    );
$$;

-- ---------------------------------------------------------------------------
-- 3. Rate limits (client writes only; trusted server functions are exempt)
-- ---------------------------------------------------------------------------
create or replace function public.enforce_rate_limits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_count integer;
begin
  if public.is_trusted_context() and v_uid is null then
    return new; -- migrations, seed, service role
  end if;

  if tg_table_name = 'bill_requests' then
    select count(*) into v_count from public.bill_requests
    where requester_id = new.requester_id and created_at > now() - interval '24 hours';
    if v_count >= 3 then
      raise exception 'You can submit up to 3 requests per day. Please try again tomorrow.' using errcode = '54000';
    end if;
    select count(*) into v_count from public.bill_requests
    where requester_id = new.requester_id and status in ('draft', 'pending_review', 'needs_info', 'active');
    if v_count >= 5 then
      raise exception 'You already have 5 open requests. Withdraw or finish one before adding another.' using errcode = '54000';
    end if;
  elsif tg_table_name = 'bill_documents' then
    select count(*) into v_count from public.bill_documents where request_id = new.request_id;
    if v_count >= 5 then
      raise exception 'A request can have up to 5 documents.' using errcode = '54000';
    end if;
    select count(*) into v_count from public.bill_documents
    where owner_id = new.owner_id and created_at > now() - interval '24 hours';
    if v_count >= 20 then
      raise exception 'Upload limit reached for today. Please try again tomorrow.' using errcode = '54000';
    end if;
  elsif tg_table_name = 'reports' then
    select count(*) into v_count from public.reports
    where reporter_id = new.reporter_id and created_at > now() - interval '24 hours';
    if v_count >= 10 then
      raise exception 'You''ve sent a lot of reports today. Our moderators are reviewing them.' using errcode = '54000';
    end if;
  elsif tg_table_name = 'user_blocks' then
    select count(*) into v_count from public.user_blocks
    where blocker_id = new.blocker_id and created_at > now() - interval '24 hours';
    if v_count >= 50 then
      raise exception 'Block limit reached for today.' using errcode = '54000';
    end if;
  end if;
  return new;
end;
$$;

create trigger bill_requests_rate_limit before insert on public.bill_requests
  for each row execute function public.enforce_rate_limits();
create trigger bill_documents_rate_limit before insert on public.bill_documents
  for each row execute function public.enforce_rate_limits();
create trigger reports_rate_limit before insert on public.reports
  for each row execute function public.enforce_rate_limits();
create trigger user_blocks_rate_limit before insert on public.user_blocks
  for each row execute function public.enforce_rate_limits();

-- ---------------------------------------------------------------------------
-- 4. Duplicate detection
-- ---------------------------------------------------------------------------
create or replace function public.normalize_title(p_title text)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(regexp_replace(btrim(coalesce(p_title, '')), '\s+', ' ', 'g'));
$$;

-- Hard stop: the same person can't have two open requests with the same title and amount.
create or replace function public.prevent_duplicate_open_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Client guard: applies to signed-in users (migrations, seed and fixtures are exempt).
  if (select auth.uid()) is null or new.status in ('rejected', 'withdrawn', 'completed') then
    return new;
  end if;
  if exists (
    select 1 from public.bill_requests r
    where r.requester_id = new.requester_id
      and r.id <> new.id
      and r.status in ('draft', 'pending_review', 'needs_info', 'active')
      and public.normalize_title(r.title) = public.normalize_title(new.title)
      and r.amount = new.amount
      and r.currency = new.currency
  ) then
    raise exception 'You already have an open request with this title and amount.' using errcode = '23505';
  end if;
  return new;
end;
$$;

create trigger bill_requests_prevent_duplicates
  before insert or update of title, amount, currency, status on public.bill_requests
  for each row execute function public.prevent_duplicate_open_request();

-- Soft warning before submitting: the caller's own open requests that look similar.
create or replace function public.my_similar_requests(p_title text, p_amount numeric, p_currency text)
returns table (id uuid, title text, status public.request_status, amount numeric, currency text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.title, r.status, r.amount::numeric, r.currency::text, r.created_at
  from public.bill_requests r
  where r.requester_id = (select auth.uid())
    and r.status in ('draft', 'pending_review', 'needs_info', 'active')
    and (
      public.normalize_title(r.title) = public.normalize_title(p_title)
      or (r.amount = p_amount and r.currency::text = upper(coalesce(p_currency, '')))
    )
  order by r.created_at desc
  limit 5;
$$;

-- The same file (by SHA-256) attached to a different request is logged for moderators.
create or replace function public.log_duplicate_document()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_matches jsonb;
begin
  if new.sha256 is null then
    return new;
  end if;
  select jsonb_agg(jsonb_build_object('document_id', d.id, 'request_id', d.request_id, 'same_owner', d.owner_id = new.owner_id))
  into v_matches
  from public.bill_documents d
  where d.sha256 = new.sha256 and d.request_id <> new.request_id;
  if v_matches is not null then
    insert into public.admin_audit_logs (actor_id, action, target_table, target_id, details)
    values (null, 'duplicate_document_detected', 'bill_documents', new.id,
      jsonb_build_object('request_id', new.request_id, 'matches', v_matches));
  end if;
  return new;
end;
$$;

create trigger bill_documents_log_duplicates
  after insert on public.bill_documents
  for each row execute function public.log_duplicate_document();

-- ---------------------------------------------------------------------------
-- 5. request_decisions — append-only moderation history with reasons
-- ---------------------------------------------------------------------------
create table public.request_decisions (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.bill_requests (id) on delete restrict,
  admin_id uuid not null references public.profiles (id) on delete restrict,
  decision public.review_decision not null,
  reason_code text not null check (reason_code in (
    'approved', 'document_unclear', 'document_mismatch', 'amount_mismatch', 'identity_unverified',
    'duplicate', 'policy_violation', 'missing_information', 'other'
  )),
  -- Shown to the requester. Required (8+ characters) for reject and request_info.
  message text check (message is null or char_length(message) <= 1000),
  created_at timestamptz not null default now(),
  constraint request_decisions_reason_matches check (
    (decision = 'approve' and reason_code = 'approved')
    or (decision <> 'approve' and reason_code <> 'approved' and char_length(coalesce(message, '')) >= 8)
  )
);
comment on table public.request_decisions is 'Every verification decision with its reason. Append-only.';
create index request_decisions_request_idx on public.request_decisions (request_id, created_at desc);

create trigger request_decisions_append_only
  before update or delete on public.request_decisions
  for each row execute function public.prevent_history_changes();

-- Requests with a decision history are kept (history can't be deleted).
drop policy bill_requests_delete_own_unpublished on public.bill_requests;
create policy bill_requests_delete_own_unpublished on public.bill_requests
  for delete to authenticated
  using (
    requester_id = (select auth.uid())
    and status in ('draft', 'pending_review', 'withdrawn', 'rejected')
    and published_at is null
    and not exists (select 1 from public.request_decisions d where d.request_id = bill_requests.id)
  );

-- ---------------------------------------------------------------------------
-- 6. Notifications: kinds, idempotency, email outbox
-- ---------------------------------------------------------------------------
alter table public.notifications add column kind text not null default 'general'
  check (kind ~ '^[a-z_]{3,40}$');
alter table public.notifications add column dedupe_key text
  check (dedupe_key is null or char_length(dedupe_key) between 3 and 200);
create unique index notifications_dedupe_idx on public.notifications (user_id, dedupe_key) where dedupe_key is not null;

create table public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  notification_id uuid references public.notifications (id) on delete set null,
  kind text not null check (kind ~ '^[a-z_]{3,40}$'),
  subject text not null check (char_length(subject) between 1 and 160),
  body text not null check (char_length(body) between 1 and 2000),
  href text check (href is null or href ~ '^/[A-Za-z0-9/_?=&.-]*$'),
  -- One email per key, ever: retries and repeated triggers never send twice.
  idempotency_key text not null unique check (char_length(idempotency_key) between 8 and 220),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 10),
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 500),
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) <= 200),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.email_outbox is 'Notification emails waiting to be sent by the server-side dispatcher (service role only).';
create index email_outbox_due_idx on public.email_outbox (next_attempt_at) where status in ('pending', 'sending');
create index email_outbox_user_idx on public.email_outbox (user_id, created_at desc);

create trigger email_outbox_set_updated_at
  before update on public.email_outbox
  for each row execute function public.set_updated_at();

-- Queues one email. Returns false when the key was already used (idempotent).
create or replace function public.queue_email(
  p_user_id uuid,
  p_kind text,
  p_subject text,
  p_body text,
  p_href text,
  p_idempotency_key text,
  p_notification_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.email_outbox (user_id, notification_id, kind, subject, body, href, idempotency_key)
  values (p_user_id, p_notification_id, p_kind, left(p_subject, 160), left(p_body, 2000), p_href, left(p_idempotency_key, 220))
  on conflict (idempotency_key) do nothing;
  return found;
end;
$$;

-- Creates an in-app notification (and optionally queues an email). Idempotent per dedupe key:
-- a repeated call with the same key creates nothing and returns null.
create or replace function public.notify(
  p_user_id uuid,
  p_kind text,
  p_title text,
  p_body text,
  p_href text default null,
  p_tone public.notification_tone default 'default',
  p_dedupe_key text default null,
  p_email boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.notifications (user_id, kind, title, body, href, tone, dedupe_key)
  values (p_user_id, p_kind, left(p_title, 120), left(p_body, 1000), p_href, p_tone, p_dedupe_key)
  on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
  returning id into v_id;

  if v_id is not null and p_email then
    perform public.queue_email(p_user_id, p_kind, p_title, p_body, p_href,
      'email:' || coalesce(p_dedupe_key, v_id::text), v_id);
  end if;
  return v_id;
end;
$$;

-- Phase 1 helper kept for compatibility: in-app only, no dedupe.
create or replace function public.notify_user(
  p_user_id uuid,
  p_title text,
  p_body text,
  p_href text default null,
  p_tone public.notification_tone default 'default'
)
returns void
language sql
security definer
set search_path = ''
as $$
  select public.notify(p_user_id, 'general', p_title, p_body, p_href, p_tone, null, false);
$$;

-- Dispatcher (service role only): claims due emails, skipping opted-out users and stale jobs.
create or replace function public.claim_email_jobs(p_limit integer default 20)
returns table (
  id uuid, user_id uuid, email text, display_name text, kind text,
  subject text, body text, href text, attempts integer, idempotency_key text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  update public.email_outbox o
  set status = 'skipped', last_error = 'Email notifications are turned off for this user', locked_at = null
  from public.profiles p
  where p.id = o.user_id and o.status = 'pending' and not p.email_notifications;

  update public.email_outbox o
  set status = 'skipped', last_error = 'Expired before it could be sent', locked_at = null
  where o.status = 'pending' and o.created_at < now() - interval '3 days';

  return query
  with picked as (
    select o.id
    from public.email_outbox o
    where (o.status = 'pending' and o.next_attempt_at <= now())
       or (o.status = 'sending' and o.locked_at < now() - interval '10 minutes')
    order by o.next_attempt_at
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
    for update skip locked
  )
  update public.email_outbox o
  set status = 'sending', locked_at = now(), attempts = o.attempts + 1
  from picked, public.profiles p, auth.users u
  where o.id = picked.id and p.id = o.user_id and u.id = o.user_id
  returning o.id, o.user_id, u.email::text, p.display_name, o.kind, o.subject, o.body, o.href, o.attempts, o.idempotency_key;
end;
$$;

-- Dispatcher (service role only): records the outcome. Failures retry with backoff
-- (1 min, 5 min, 30 min, 2 h) until max_attempts, then become "failed".
create or replace function public.complete_email_job(
  p_id uuid,
  p_success boolean,
  p_provider_message_id text default null,
  p_error text default null,
  p_permanent boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.email_outbox%rowtype;
begin
  select * into v_job from public.email_outbox where id = p_id for update;
  if not found or v_job.status <> 'sending' then
    return; -- already completed: completing twice is a no-op
  end if;
  if p_success then
    update public.email_outbox
    set status = 'sent', sent_at = now(), locked_at = null, last_error = null,
        provider_message_id = left(p_provider_message_id, 200)
    where id = p_id;
  elsif p_permanent or v_job.attempts >= v_job.max_attempts then
    update public.email_outbox
    set status = 'failed', locked_at = null, last_error = left(coalesce(p_error, 'Unknown error'), 500)
    where id = p_id;
  else
    update public.email_outbox
    set status = 'pending', locked_at = null, last_error = left(coalesce(p_error, 'Unknown error'), 500),
        next_attempt_at = now() + ((array[1, 5, 30, 120, 720])[least(v_job.attempts, 5)] * interval '1 minute')
    where id = p_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Pledges — simulated support with honest stages
-- ---------------------------------------------------------------------------
create table public.pledges (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.bill_requests (id) on delete cascade,
  donor_id uuid not null references public.profiles (id) on delete cascade,
  amount public.money_amount not null,
  currency public.currency_code not null,
  -- committed: the donor intends to give this amount.
  -- payment_pending: the donor is ready to pay, but BillSwipe has no payment integration yet.
  -- paid: reserved for a future, audited payment integration; impossible until then.
  stage text not null default 'committed' check (stage in ('committed', 'payment_pending', 'paid', 'cancelled')),
  message text check (message is null or char_length(message) <= 280),
  is_simulated boolean not null default true check (is_simulated),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pledges_paid_requires_payment_integration check (stage <> 'paid')
);
comment on table public.pledges is 'Simulated pledges. No money moves; "paid" is blocked until a real payment integration exists.';
create unique index pledges_one_active_per_donor on public.pledges (request_id, donor_id)
  where stage in ('committed', 'payment_pending');
create index pledges_donor_idx on public.pledges (donor_id, created_at desc);
create index pledges_request_idx on public.pledges (request_id);

create trigger pledges_set_updated_at
  before update on public.pledges
  for each row execute function public.set_updated_at();
create trigger pledges_check_currency
  before insert or update of currency, request_id on public.pledges
  for each row execute function public.check_contribution_currency();

create or replace function public.pledge_support(p_request_id uuid, p_amount numeric, p_message text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_request public.bill_requests%rowtype;
  v_id uuid;
  v_count integer;
begin
  if v_uid is null then
    raise exception 'Sign in to pledge support' using errcode = '42501';
  end if;
  if not public.is_active_user(v_uid) then
    raise exception 'Suspended accounts cannot pledge' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter a positive amount with at most 2 decimals' using errcode = '22023';
  end if;
  if not public.can_interact_with_request(p_request_id) then
    raise exception 'This request is not accepting pledges' using errcode = '42501';
  end if;
  select * into v_request from public.bill_requests where id = p_request_id;
  if p_amount > v_request.amount then
    raise exception 'A pledge can''t be more than the bill amount' using errcode = '22023';
  end if;
  select count(*) into v_count from public.pledges where donor_id = v_uid and created_at > now() - interval '24 hours';
  if v_count >= 20 then
    raise exception 'Pledge limit reached for today.' using errcode = '54000';
  end if;
  if exists (select 1 from public.pledges where request_id = p_request_id and donor_id = v_uid and stage in ('committed', 'payment_pending')) then
    raise exception 'You already have an active pledge on this request' using errcode = '23505';
  end if;

  insert into public.pledges (request_id, donor_id, amount, currency, message)
  values (p_request_id, v_uid, p_amount, v_request.currency, nullif(btrim(coalesce(p_message, '')), ''))
  returning id into v_id;

  perform public.notify(
    v_request.requester_id, 'donor_pledge', 'New pledge of support',
    format('A donor pledged %s %s toward "%s". This is a pledge, not a payment: no money has moved.', p_amount, v_request.currency, v_request.title),
    '/dashboard/requester', 'success', 'pledge:' || v_id, true
  );
  return v_id;
end;
$$;

create or replace function public.set_pledge_stage(p_pledge_id uuid, p_stage text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_pledge public.pledges%rowtype;
begin
  if p_stage = 'paid' then
    raise exception 'Payments aren''t available on BillSwipe yet, so a pledge can''t be marked as paid' using errcode = '0A000';
  end if;
  if p_stage not in ('payment_pending', 'cancelled') then
    raise exception 'Invalid pledge stage' using errcode = '22023';
  end if;
  select * into v_pledge from public.pledges where id = p_pledge_id for update;
  if not found or v_pledge.donor_id is distinct from v_uid then
    raise exception 'Pledge not found' using errcode = '42501';
  end if;
  if not (
    (v_pledge.stage = 'committed' and p_stage in ('payment_pending', 'cancelled'))
    or (v_pledge.stage = 'payment_pending' and p_stage = 'cancelled')
  ) then
    raise exception 'A % pledge can''t move to %', v_pledge.stage, p_stage using errcode = '22023';
  end if;
  update public.pledges set stage = p_stage where id = p_pledge_id;
end;
$$;

-- The Phase 1 simulated-contribution RPCs add to amount_raised, which reads as money raised.
-- Real accounts use pledges instead, so clients can no longer call them.
revoke execute on function public.record_simulated_contribution(uuid, numeric, public.contribution_kind, text) from authenticated;
revoke execute on function public.set_commitment_status(uuid, public.contribution_status) from authenticated;

-- ---------------------------------------------------------------------------
-- Notifications from the core loop
-- ---------------------------------------------------------------------------

-- Requester: "we received your request" on submit / resubmit.
create or replace function public.notify_request_submitted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status <> 'pending_review' then
    return new;
  end if;
  if tg_op = 'INSERT' or old.status <> 'pending_review' then
    perform public.notify(
      new.requester_id, 'request_submitted', 'We received your request',
      format('"%s" is waiting for review. We''ll let you know when a moderator has looked at it.', new.title),
      '/dashboard/requester', 'default',
      'submitted:' || new.id || ':' || to_char(now(), 'YYYYMMDDHH24MISSUS'), true
    );
  end if;
  return new;
end;
$$;

create trigger bill_requests_notify_submitted
  after insert or update on public.bill_requests
  for each row execute function public.notify_request_submitted();

-- Requester: a donor showed interest (in-app per donor; at most one email per request per day).
create or replace function public.notify_donor_interest()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.bill_requests%rowtype;
  v_notification uuid;
begin
  if new.direction <> 'right' then
    return new;
  end if;
  select * into v_request from public.bill_requests where id = new.request_id;
  v_notification := public.notify(
    v_request.requester_id, 'donor_interest', 'Someone is interested in your request',
    format('A donor swiped right on "%s".', v_request.title),
    '/dashboard/requester', 'success', 'interest:' || new.request_id || ':' || new.user_id, false
  );
  if v_notification is not null then
    perform public.queue_email(
      v_request.requester_id, 'donor_interest', 'Donors are interested in your request',
      format('New donors showed interest in "%s" today. Open BillSwipe to see your request''s progress.', v_request.title),
      '/dashboard/requester',
      'email:interest:' || new.request_id || ':' || to_char(now(), 'YYYY-MM-DD'),
      v_notification
    );
  end if;
  return new;
end;
$$;

create trigger swipes_notify_interest
  after insert on public.swipes
  for each row execute function public.notify_donor_interest();

-- ---------------------------------------------------------------------------
-- Swipes and saves respect blocks
-- ---------------------------------------------------------------------------
drop policy swipes_insert_own_discoverable on public.swipes;
create policy swipes_insert_own_discoverable on public.swipes
  for insert to authenticated
  with check (user_id = (select auth.uid()) and public.can_interact_with_request(request_id));

drop policy saved_requests_insert_own on public.saved_requests;
create policy saved_requests_insert_own on public.saved_requests
  for insert to authenticated
  with check (user_id = (select auth.uid()) and public.can_interact_with_request(request_id));

-- ---------------------------------------------------------------------------
-- 8. Reads: discovery and dashboards (safe projection; never documents or moderation fields)
-- ---------------------------------------------------------------------------
create or replace function public.discover_feed(
  p_category text default null,
  p_country text default null,
  p_include_swiped boolean default false,
  p_limit integer default 50,
  p_request_id uuid default null
)
returns table (
  id uuid, title text, summary text, story text, category public.bill_category,
  amount numeric, currency text, country_code text, city text, due_date date, breakdown jsonb,
  requester_name text, requester_avatar_path text,
  interested_count bigint, pledged_total numeric, pledgers_count bigint,
  published_at timestamptz, created_at timestamptz, my_swipe public.swipe_direction, is_saved boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.title, r.summary, r.story, r.category,
    r.amount::numeric, r.currency::text, r.country_code::text, r.city, r.due_date, r.breakdown,
    p.display_name, p.avatar_path,
    (select count(*) from public.swipes s where s.request_id = r.id and s.direction = 'right'),
    coalesce((select sum(pl.amount) from public.pledges pl where pl.request_id = r.id and pl.stage in ('committed', 'payment_pending')), 0)::numeric,
    (select count(*) from public.pledges pl where pl.request_id = r.id and pl.stage in ('committed', 'payment_pending')),
    r.published_at, r.created_at,
    (select s.direction from public.swipes s where s.request_id = r.id and s.user_id = (select auth.uid())),
    exists (select 1 from public.saved_requests sr where sr.request_id = r.id and sr.user_id = (select auth.uid()))
  from public.bill_requests r
  join public.profiles p on p.id = r.requester_id
  where (select auth.uid()) is not null
    and r.status = 'active' and r.verification_status = 'verified' and not r.is_flagged and p.status = 'active'
    and r.requester_id <> (select auth.uid())
    and not public.is_blocked_between(r.requester_id, (select auth.uid()))
    and (p_include_swiped or not exists (select 1 from public.swipes s where s.request_id = r.id and s.user_id = (select auth.uid())))
    and (p_category is null or r.category::text = p_category)
    and (p_country is null or r.country_code::text = upper(p_country))
    and (p_request_id is null or r.id = p_request_id)
  order by r.published_at desc nulls last, r.created_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

-- One discoverable request (same projection), e.g. for /requests/[id] and saved items.
create or replace function public.get_public_request(p_request_id uuid)
returns table (
  id uuid, title text, summary text, story text, category public.bill_category,
  amount numeric, currency text, country_code text, city text, due_date date, breakdown jsonb,
  requester_name text, requester_avatar_path text,
  interested_count bigint, pledged_total numeric, pledgers_count bigint,
  published_at timestamptz, created_at timestamptz, my_swipe public.swipe_direction, is_saved boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select f.* from public.discover_feed(null, null, true, 1, p_request_id) f;
$$;

-- Donor dashboard: everything the caller swiped right on, saved or pledged, with current status.
-- Requests that are no longer public show only their title and an "unavailable" state.
create or replace function public.my_supported_requests()
returns table (
  id uuid, title text, category public.bill_category, amount numeric, currency text,
  city text, country_code text, due_date date,
  public_status text, interested boolean, saved boolean,
  pledge_id uuid, pledge_amount numeric, pledge_stage text, pledge_created_at timestamptz,
  last_activity_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select s.request_id, s.created_at as at from public.swipes s where s.user_id = (select auth.uid()) and s.direction = 'right'
    union all
    select sr.request_id, sr.created_at from public.saved_requests sr where sr.user_id = (select auth.uid())
    union all
    select pl.request_id, pl.created_at from public.pledges pl where pl.donor_id = (select auth.uid())
  ), ids as (
    select request_id, max(at) as last_at from mine group by request_id
  )
  select r.id, r.title, r.category, r.amount::numeric, r.currency::text, r.city, r.country_code::text, r.due_date,
    case
      when public.is_request_discoverable(r.id) and not public.is_blocked_between(r.requester_id, (select auth.uid())) then 'active'
      when r.status = 'completed' then 'completed'
      when r.status = 'withdrawn' then 'withdrawn'
      else 'unavailable'
    end,
    exists (select 1 from public.swipes s where s.request_id = r.id and s.user_id = (select auth.uid()) and s.direction = 'right'),
    exists (select 1 from public.saved_requests sr where sr.request_id = r.id and sr.user_id = (select auth.uid())),
    pl.id, pl.amount::numeric, pl.stage, pl.created_at,
    ids.last_at
  from ids
  join public.bill_requests r on r.id = ids.request_id
  left join lateral (
    select * from public.pledges x
    where x.request_id = r.id and x.donor_id = (select auth.uid())
    order by (x.stage in ('committed', 'payment_pending')) desc, x.created_at desc
    limit 1
  ) pl on true
  order by ids.last_at desc;
$$;

-- Requester dashboard: engagement numbers for the caller's own requests.
create or replace function public.my_request_stats()
returns table (request_id uuid, interested_count bigint, saves_count bigint, pledged_total numeric, pledgers_count bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id,
    (select count(*) from public.swipes s where s.request_id = r.id and s.direction = 'right'),
    (select count(*) from public.saved_requests sr where sr.request_id = r.id),
    coalesce((select sum(pl.amount) from public.pledges pl where pl.request_id = r.id and pl.stage in ('committed', 'payment_pending')), 0)::numeric,
    (select count(*) from public.pledges pl where pl.request_id = r.id and pl.stage in ('committed', 'payment_pending'))
  from public.bill_requests r
  where r.requester_id = (select auth.uid());
$$;

-- Blocks: block whoever posted a request, without the client needing their id.
create or replace function public.block_requester_of(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_requester uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to block someone' using errcode = '42501';
  end if;
  select requester_id into v_requester from public.bill_requests where id = p_request_id;
  if v_requester is null or not (public.is_request_discoverable(p_request_id) or public.is_blocked_between(v_requester, v_uid)) then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if v_requester = v_uid then
    raise exception 'You can''t block yourself' using errcode = '22023';
  end if;
  -- Runs the rate limit (the trigger sees auth.uid()).
  insert into public.user_blocks (blocker_id, blocked_id) values (v_uid, v_requester)
  on conflict (blocker_id, blocked_id) do nothing;
  -- Hide their content immediately: drop saves of their requests.
  delete from public.saved_requests sr using public.bill_requests r
  where sr.user_id = v_uid and r.id = sr.request_id and r.requester_id = v_requester;
end;
$$;

create or replace function public.my_blocked_users()
returns table (user_id uuid, display_name text, blocked_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select b.blocked_id, p.display_name, b.created_at
  from public.user_blocks b join public.profiles p on p.id = b.blocked_id
  where b.blocker_id = (select auth.uid())
  order by b.created_at desc;
$$;

-- ---------------------------------------------------------------------------
-- 9. Admin: decisions with reasons, audited document preview, signals, users, reports
-- ---------------------------------------------------------------------------
drop function public.admin_decide_request(uuid, public.review_decision, text);

create or replace function public.admin_decide_request(
  p_request_id uuid,
  p_decision public.review_decision,
  p_message text default null,
  p_reason_code text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.require_admin();
  v_request public.bill_requests%rowtype;
  v_review public.verification_reviews%rowtype;
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
  v_reason text;
  v_key text;
begin
  select * into v_request from public.bill_requests where id = p_request_id for update;
  if not found then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if v_request.requester_id = v_admin then
    raise exception 'You cannot decide on your own request' using errcode = '42501';
  end if;
  if v_request.status not in ('pending_review', 'needs_info') then
    raise exception 'Only requests awaiting review can be decided (current status: %)', v_request.status using errcode = '22023';
  end if;
  v_key := 'decision:' || p_request_id || ':' || to_char(now(), 'YYYYMMDDHH24MISSUS');

  if p_decision = 'approve' then
    select * into v_review from public.verification_reviews
    where request_id = p_request_id order by review_seq desc limit 1;
    if not found or v_review.identity_check <> 'passed' or v_review.document_check <> 'passed' or v_review.recipient_check <> 'passed' then
      raise exception 'Record a review with identity, document and recipient checks all passed before approving' using errcode = '22023';
    end if;
    update public.verification_reviews set decision = 'approve' where id = v_review.id;
    update public.bill_requests
    set status = 'active', verification_status = 'verified', moderator_message = null, published_at = coalesce(published_at, now())
    where id = p_request_id;
    update public.bill_documents set status = 'accepted' where request_id = p_request_id and status in ('uploaded', 'under_review');
    insert into public.request_decisions (request_id, admin_id, decision, reason_code, message)
    values (p_request_id, v_admin, 'approve', 'approved', v_message);
    perform public.notify(v_request.requester_id, 'request_approved', 'Your request is live',
      format('"%s" was approved and is now visible to donors.', v_request.title),
      '/dashboard/requester', 'success', v_key, true);
  else
    if v_message is null or char_length(v_message) < 8 then
      raise exception 'Give the requester a reason of at least 8 characters' using errcode = '22023';
    end if;
    v_reason := coalesce(nullif(btrim(coalesce(p_reason_code, '')), ''), case when p_decision = 'reject' then 'other' else 'missing_information' end);
    if v_reason = 'approved' or v_reason not in (
      'document_unclear', 'document_mismatch', 'amount_mismatch', 'identity_unverified',
      'duplicate', 'policy_violation', 'missing_information', 'other') then
      raise exception 'Choose a valid reason' using errcode = '22023';
    end if;
    update public.bill_requests
    set status = case when p_decision = 'reject' then 'rejected'::public.request_status else 'needs_info'::public.request_status end,
        verification_status = case when p_decision = 'reject' then 'rejected'::public.verification_status else 'pending'::public.verification_status end,
        moderator_message = v_message
    where id = p_request_id;
    insert into public.request_decisions (request_id, admin_id, decision, reason_code, message)
    values (p_request_id, v_admin, p_decision, v_reason, v_message);
    perform public.notify(
      v_request.requester_id,
      case when p_decision = 'reject' then 'request_rejected' else 'request_needs_info' end,
      case when p_decision = 'reject' then 'Request not approved' else 'More information needed' end,
      format('"%s": %s', v_request.title, v_message),
      '/dashboard/requester', 'warning', v_key, true
    );
  end if;

  perform public.record_audit_event(
    'decide_request', 'bill_requests', p_request_id,
    jsonb_build_object('decision', p_decision, 'reason', coalesce(v_reason, 'approved'), 'previous_status', v_request.status, 'message', v_message)
  );
end;
$$;

-- Admin opens a private document: audited, never their own, moves "uploaded" to "under_review".
-- Returns the storage path; the server then creates a 60-second signed URL (Storage RLS re-checks is_admin()).
create or replace function public.admin_open_document(p_document_id uuid)
returns table (storage_path text, file_name text, mime_type text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_admin uuid := public.require_admin();
  v_doc public.bill_documents%rowtype;
begin
  select * into v_doc from public.bill_documents where id = p_document_id for update;
  if not found then
    raise exception 'Document not found' using errcode = 'P0002';
  end if;
  if v_doc.owner_id = v_admin then
    raise exception 'You cannot review your own document' using errcode = '42501';
  end if;
  if v_doc.status = 'uploaded' then
    update public.bill_documents set status = 'under_review' where id = p_document_id;
  end if;
  perform public.record_audit_event('view_document', 'bill_documents', p_document_id,
    jsonb_build_object('request_id', v_doc.request_id));
  return query select v_doc.storage_path, v_doc.file_name, v_doc.mime_type;
end;
$$;

-- Risk signals for a request under review (admins only).
create or replace function public.admin_request_signals(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.require_admin();
  v_request public.bill_requests%rowtype;
begin
  select * into v_request from public.bill_requests where id = p_request_id;
  if not found then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'duplicate_documents', coalesce((
      select jsonb_agg(distinct jsonb_build_object('request_id', o.request_id, 'title', r2.title, 'status', r2.status, 'same_requester', o.owner_id = v_request.requester_id))
      from public.bill_documents d
      join public.bill_documents o on o.sha256 = d.sha256 and o.request_id <> d.request_id
      join public.bill_requests r2 on r2.id = o.request_id
      where d.request_id = p_request_id and d.sha256 is not null
    ), '[]'::jsonb),
    'similar_requests', coalesce((
      select jsonb_agg(jsonb_build_object('request_id', r2.id, 'title', r2.title, 'status', r2.status, 'same_requester', r2.requester_id = v_request.requester_id))
      from public.bill_requests r2
      where r2.id <> p_request_id
        and (
          public.normalize_title(r2.title) = public.normalize_title(v_request.title)
          or (r2.amount = v_request.amount and r2.currency = v_request.currency and r2.due_date = v_request.due_date)
        )
    ), '[]'::jsonb),
    'open_reports', (select count(*) from public.reports where request_id = p_request_id and status = 'open'),
    'document_count', (select count(*) from public.bill_documents where request_id = p_request_id),
    'requester', (
      select jsonb_build_object(
        'account_age_days', (current_date - p.created_at::date),
        'status', p.status,
        'total_requests', (select count(*) from public.bill_requests x where x.requester_id = p.id),
        'rejected_requests', (select count(*) from public.bill_requests x where x.requester_id = p.id and x.status = 'rejected'),
        'blocked_by_count', (select count(*) from public.user_blocks b where b.blocked_id = p.id)
      )
      from public.profiles p where p.id = v_request.requester_id
    )
  );
end;
$$;

-- User directory for moderators (includes email, which only admins may see).
create or replace function public.admin_list_users(p_search text default null, p_limit integer default 200)
returns table (
  id uuid, display_name text, email text, status public.account_status, is_admin boolean,
  active_mode public.user_mode, country_code text, created_at timestamptz,
  requests_count bigint, open_reports_against bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.require_admin();
  return query
  select p.id, p.display_name, u.email::text, p.status, p.is_admin, p.active_mode, p.country_code::text, p.created_at,
    (select count(*) from public.bill_requests r where r.requester_id = p.id),
    (select count(*) from public.reports rp join public.bill_requests r on r.id = rp.request_id where r.requester_id = p.id and rp.status = 'open')
  from public.profiles p
  join auth.users u on u.id = p.id
  where p_search is null or p_search = ''
     or p.display_name ilike '%' || p_search || '%'
     or u.email ilike '%' || p_search || '%'
  order by p.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 500);
end;
$$;

-- Report resolution now tells the reporter it was reviewed (no details of the outcome).
create or replace function public.admin_resolve_report(p_report_id uuid, p_status public.report_status, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.require_admin();
  v_report public.reports%rowtype;
begin
  if p_status = 'open' then
    raise exception 'Resolve or dismiss the report' using errcode = '22023';
  end if;
  update public.reports
  set status = p_status, resolved_by = v_admin, resolved_at = now(), resolution_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = p_report_id and status = 'open'
  returning * into v_report;
  if not found then
    raise exception 'Open report not found' using errcode = 'P0002';
  end if;
  perform public.record_audit_event(
    case when p_status = 'resolved' then 'resolve_report' else 'dismiss_report' end, 'reports', p_report_id,
    jsonb_build_object('request_id', v_report.request_id, 'note', p_note)
  );
  perform public.notify(v_report.reporter_id, 'report_reviewed', 'Thanks for your report',
    'A moderator reviewed a request you reported. Thank you for helping keep BillSwipe safe.',
    '/discover', 'default', 'report:' || p_report_id, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants and RLS for new objects
-- ---------------------------------------------------------------------------
revoke all on public.user_blocks, public.request_decisions, public.email_outbox, public.pledges from anon, authenticated;
grant all on public.user_blocks, public.request_decisions, public.email_outbox, public.pledges to service_role;

alter table public.user_blocks enable row level security;
alter table public.request_decisions enable row level security;
alter table public.email_outbox enable row level security;
alter table public.pledges enable row level security;

-- user_blocks: manage your own list
grant select, delete on public.user_blocks to authenticated;
grant insert (blocker_id, blocked_id) on public.user_blocks to authenticated;
create policy user_blocks_select_own on public.user_blocks for select to authenticated
  using (blocker_id = (select auth.uid()));
create policy user_blocks_insert_own on public.user_blocks for insert to authenticated
  with check (blocker_id = (select auth.uid()));
create policy user_blocks_update_none on public.user_blocks for update to authenticated using (false);
create policy user_blocks_delete_own on public.user_blocks for delete to authenticated
  using (blocker_id = (select auth.uid()));

-- request_decisions: requester sees decisions on their own requests; admins see all; nobody writes directly
grant select on public.request_decisions to authenticated;
create policy request_decisions_select_owner_or_admin on public.request_decisions for select to authenticated
  using (public.owns_request(request_id) or public.is_admin());
create policy request_decisions_insert_none on public.request_decisions for insert to authenticated with check (false);
create policy request_decisions_update_none on public.request_decisions for update to authenticated using (false);
create policy request_decisions_delete_none on public.request_decisions for delete to authenticated using (false);

-- email_outbox: admins can read delivery status; only the service role writes
grant select on public.email_outbox to authenticated;
create policy email_outbox_select_admin on public.email_outbox for select to authenticated using (public.is_admin());
create policy email_outbox_insert_none on public.email_outbox for insert to authenticated with check (false);
create policy email_outbox_update_none on public.email_outbox for update to authenticated using (false);
create policy email_outbox_delete_none on public.email_outbox for delete to authenticated using (false);

-- pledges: donor, request owner and admins read; writes only via pledge_support / set_pledge_stage
grant select on public.pledges to authenticated;
create policy pledges_select_related on public.pledges for select to authenticated
  using (donor_id = (select auth.uid()) or public.owns_request(request_id) or public.is_admin());
create policy pledges_insert_none on public.pledges for insert to authenticated with check (false);
create policy pledges_update_none on public.pledges for update to authenticated using (false);
create policy pledges_delete_none on public.pledges for delete to authenticated using (false);

-- Functions. New functions are executable by PUBLIC by default, and migration 3's default-privilege
-- revoke doesn't reliably cover later objects, so every function in this migration starts closed.
revoke execute on function
  public.prevent_history_changes(),
  public.is_blocked_between(uuid, uuid),
  public.can_interact_with_request(uuid),
  public.enforce_rate_limits(),
  public.normalize_title(text),
  public.prevent_duplicate_open_request(),
  public.my_similar_requests(text, numeric, text),
  public.log_duplicate_document(),
  public.queue_email(uuid, text, text, text, text, text, uuid),
  public.notify(uuid, text, text, text, text, public.notification_tone, text, boolean),
  public.notify_user(uuid, text, text, text, public.notification_tone),
  public.claim_email_jobs(integer),
  public.complete_email_job(uuid, boolean, text, text, boolean),
  public.pledge_support(uuid, numeric, text),
  public.set_pledge_stage(uuid, text),
  public.notify_request_submitted(),
  public.notify_donor_interest(),
  public.discover_feed(text, text, boolean, integer, uuid),
  public.get_public_request(uuid),
  public.my_supported_requests(),
  public.my_request_stats(),
  public.block_requester_of(uuid),
  public.my_blocked_users(),
  public.admin_decide_request(uuid, public.review_decision, text, text),
  public.admin_open_document(uuid),
  public.admin_request_signals(uuid),
  public.admin_list_users(text, integer),
  public.admin_resolve_report(uuid, public.report_status, text)
from public, anon, authenticated;

grant execute on function public.is_blocked_between(uuid, uuid) to authenticated;
grant execute on function public.can_interact_with_request(uuid) to authenticated;
grant execute on function public.my_similar_requests(text, numeric, text) to authenticated;
grant execute on function public.pledge_support(uuid, numeric, text) to authenticated;
grant execute on function public.set_pledge_stage(uuid, text) to authenticated;
grant execute on function public.discover_feed(text, text, boolean, integer, uuid) to authenticated;
grant execute on function public.get_public_request(uuid) to authenticated;
grant execute on function public.my_supported_requests() to authenticated;
grant execute on function public.my_request_stats() to authenticated;
grant execute on function public.block_requester_of(uuid) to authenticated;
grant execute on function public.my_blocked_users() to authenticated;
grant execute on function public.admin_decide_request(uuid, public.review_decision, text, text) to authenticated;
grant execute on function public.admin_open_document(uuid) to authenticated;
grant execute on function public.admin_request_signals(uuid) to authenticated;
grant execute on function public.admin_list_users(text, integer) to authenticated;
grant execute on function public.admin_resolve_report(uuid, public.report_status, text) to authenticated;

-- Server-side email dispatcher only (service role). Never granted to API roles.
grant execute on function public.claim_email_jobs(integer) to service_role;
grant execute on function public.complete_email_job(uuid, boolean, text, text, boolean) to service_role;
grant execute on function public.notify(uuid, text, text, text, text, public.notification_tone, text, boolean) to service_role;
grant execute on function public.queue_email(uuid, text, text, text, text, text, uuid) to service_role;
-- Deliberately NOT granted to anon/authenticated: notify, queue_email, notify_user, claim_email_jobs,
-- complete_email_job, enforce_rate_limits, prevent_* and all trigger functions.
