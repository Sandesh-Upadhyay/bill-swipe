-- Phase 3 core loop: blocks, discovery, interest/pledges, decisions with reasons,
-- duplicates, rate limits, audited document access, and the email outbox.
begin;
\ir _helpers.psql
select plan(60);

-- Setup ---------------------------------------------------------------------------------
select tests.remember('admin', tests.create_user('admin3@test.local', 'Admin'));
select tests.make_admin(tests.uid('admin'));
select tests.remember('rq', tests.create_user('rq@test.local', 'Requester'));
select tests.remember('dn', tests.create_user('dn@test.local', 'Donor One'));
select tests.remember('d2', tests.create_user('d2@test.local', 'Donor Two'));
select tests.remember('live', tests.create_request(tests.uid('rq'), 'active', 'verified', 500));
select tests.remember('dn_live', tests.create_request(tests.uid('dn'), 'active', 'verified', 300));
select tests.remember('pending', tests.create_request(tests.uid('rq'), 'pending_review', 'pending', 250));

-- Discovery: safe projection, only discoverable, never your own ---------------------------
select tests.authenticate_as(tests.uid('d2'));
select is((select count(*) from public.discover_feed() where id = tests.uid('live')), 1::bigint,
  'a verified, active request appears in the donor feed');
select is((select count(*) from public.discover_feed() where id = tests.uid('pending')), 0::bigint,
  'requests awaiting review never appear in the feed');
select is((select pledged_total from public.discover_feed() where id = tests.uid('live')), 0::numeric,
  'the feed reports pledged totals, starting at zero');
select is((select count(*) from public.get_public_request(tests.uid('live'))), 1::bigint,
  'a single public request can be read through get_public_request');
select tests.clear_authentication();
select tests.authenticate_as(tests.uid('rq'));
select is((select count(*) from public.discover_feed() where id = tests.uid('live')), 0::bigint,
  'requesters never see their own request in the feed');
select tests.clear_authentication();
select tests.authenticate_as_anon();
select throws_ok($$select * from public.discover_feed()$$, '42501', null, 'signed-out visitors cannot call the live feed');
select tests.clear_authentication();

-- Blocking --------------------------------------------------------------------------------
select tests.authenticate_as(tests.uid('dn'));
select lives_ok($$select public.block_requester_of(tests.uid('live'))$$, 'a donor can block the person behind a request');
select is((select count(*) from public.discover_feed() where id = tests.uid('live')), 0::bigint,
  'a blocked requester''s requests disappear from the blocker''s feed');
select throws_ok($$insert into public.swipes (user_id, request_id, direction) values (tests.uid('dn'), tests.uid('live'), 'right')$$,
  '42501', null, 'the blocker cannot swipe on the blocked user''s request');
select is((select count(*) from public.my_blocked_users()), 1::bigint, 'blocked users are listed for the blocker');
select throws_ok(format($$insert into public.user_blocks (blocker_id, blocked_id) values (%L, %L)$$, tests.uid('dn'), tests.uid('dn')),
  '23514', null, 'you cannot block yourself');
select tests.clear_authentication();
select tests.authenticate_as(tests.uid('rq'));
select throws_ok($$insert into public.saved_requests (user_id, request_id) values (tests.uid('rq'), tests.uid('dn_live'))$$,
  '42501', null, 'a block works both ways: the blocked user cannot save the blocker''s request');
select is((select count(*) from public.user_blocks), 0::bigint, 'users cannot see who has blocked them');
select tests.clear_authentication();
select tests.authenticate_as(tests.uid('dn'));
delete from public.user_blocks where blocker_id = tests.uid('dn');
select is((select count(*) from public.discover_feed() where id = tests.uid('live')), 1::bigint,
  'unblocking brings the request back');
select tests.clear_authentication();

-- Interest notifications are idempotent ---------------------------------------------------
select tests.authenticate_as(tests.uid('d2'));
insert into public.swipes (user_id, request_id, direction) values (tests.uid('d2'), tests.uid('live'), 'right');
delete from public.swipes where user_id = tests.uid('d2') and request_id = tests.uid('live');
insert into public.swipes (user_id, request_id, direction) values (tests.uid('d2'), tests.uid('live'), 'right');
select is((select count(*) from public.discover_feed() where id = tests.uid('live')), 0::bigint,
  'requests you already swiped on leave your feed');
select is((select my_swipe from public.discover_feed(null, null, true) where id = tests.uid('live')), 'right'::public.swipe_direction,
  'your own swipe is reported when swiped requests are included');
select tests.clear_authentication();
select is((select count(*) from public.notifications where user_id = tests.uid('rq') and kind = 'donor_interest'), 1::bigint,
  'the requester gets one interest notification per donor, even after undo and re-swipe');
select is((select count(*) from public.email_outbox where user_id = tests.uid('rq') and kind = 'donor_interest'), 1::bigint,
  'interest emails are queued at most once per request per day');

-- Pledges: honest stages, never "paid" ----------------------------------------------------
select tests.authenticate_as(tests.uid('d2'));
select lives_ok($$select public.pledge_support(tests.uid('live'), 100, 'Hope this helps')$$, 'a donor can pledge support');
select throws_ok($$select public.pledge_support(tests.uid('live'), 50, null)$$, '23505', null,
  'one active pledge per donor per request');
select throws_ok($$select public.pledge_support(tests.uid('dn_live'), 300.50, null)$$, '22023', null,
  'a pledge cannot exceed the bill amount');
select tests.remember('pledge', (select id from public.pledges where donor_id = tests.uid('d2') and request_id = tests.uid('live')));
select throws_ok($$select public.set_pledge_stage(tests.uid('pledge'), 'paid')$$, '0A000', null,
  'a pledge can never be marked paid while no payment integration exists');
select throws_ok($$update public.pledges set stage = 'payment_pending' where id = tests.uid('pledge')$$, '42501', null,
  'pledges cannot be edited directly');
select lives_ok($$select public.set_pledge_stage(tests.uid('pledge'), 'payment_pending')$$, 'committed → payment pending');
select throws_ok($$select public.set_pledge_stage(tests.uid('pledge'), 'payment_pending')$$, '22023', null,
  'invalid stage transitions are rejected');
select is((select pledged_total from public.discover_feed(null, null, true) where id = tests.uid('live')), 100::numeric,
  'pending pledges count toward the pledged total');
select lives_ok($$select public.set_pledge_stage(tests.uid('pledge'), 'cancelled')$$, 'a donor can cancel a pledge');
select tests.clear_authentication();
select is((select amount_raised from public.bill_requests where id = tests.uid('live')), 0.00::numeric(14, 2),
  'pledges never change amount_raised: no money has moved');
select is((select count(*) from public.notifications where user_id = tests.uid('rq') and kind = 'donor_pledge'), 1::bigint,
  'the requester is told about a pledge');
select ok((select body from public.notifications where user_id = tests.uid('rq') and kind = 'donor_pledge') like '%not a payment%',
  'pledge notifications say clearly that no payment was made');
select tests.authenticate_as(tests.uid('rq'));
select throws_ok($$select public.pledge_support(tests.uid('live'), 10, null)$$, '42501', null,
  'requesters cannot pledge to their own request');
select is((select count(*) from public.pledges where request_id = tests.uid('live')), 1::bigint,
  'requesters can see pledges on their own request');
select tests.clear_authentication();

-- Decisions with reasons, append-only -----------------------------------------------------
select tests.remember('pending2', tests.create_request(tests.uid('rq'), 'pending_review', 'pending', 260));
update public.bill_requests set title = 'Second test water bill' where id = tests.uid('pending2');
select tests.authenticate_as(tests.uid('admin'));
select public.admin_record_review(tests.uid('pending'), 'passed', 'passed', 'passed', null);
select lives_ok($$select public.admin_decide_request(tests.uid('pending'), 'approve')$$, 'an admin can approve after a passing review');
select throws_ok($$select public.admin_decide_request(tests.uid('pending2'), 'reject', 'The document is unreadable', 'approved')$$,
  '22023', null, 'a rejection needs a real reason code');
select lives_ok($$select public.admin_decide_request(tests.uid('pending2'), 'reject', 'The document is unreadable', 'document_unclear')$$,
  'an admin can reject with a reason');
select tests.clear_authentication();
select is((select reason_code from public.request_decisions where request_id = tests.uid('pending2')), 'document_unclear',
  'the decision and its reason are recorded');
select throws_ok(format($$update public.request_decisions set message = 'changed later' where request_id = %L$$, tests.uid('pending2')),
  '42501', null, 'decision history is append-only, even for the database owner');
select is((select count(*) from public.email_outbox where user_id = tests.uid('rq') and kind in ('request_approved', 'request_rejected')), 2::bigint,
  'approval and rejection emails are queued');
select tests.authenticate_as(tests.uid('rq'));
select is((select count(*) from public.request_decisions), 2::bigint, 'requesters can read decisions on their own requests');
delete from public.bill_requests where id = tests.uid('pending2');
select is((select count(*) from public.bill_requests where id = tests.uid('pending2')), 1::bigint,
  'requests with a decision history cannot be deleted');
select tests.clear_authentication();
select tests.authenticate_as(tests.uid('d2'));
select is((select count(*) from public.request_decisions), 0::bigint, 'other users cannot read decisions');
select tests.clear_authentication();

-- Duplicates ------------------------------------------------------------------------------
select tests.authenticate_as(tests.uid('rq'));
select throws_ok(format($$insert into public.bill_requests (requester_id, title, summary, story, category, amount, currency, country_code, city, due_date)
  values (%L, 'Test electricity bill', repeat('x', 40), repeat('y', 130), 'electricity', 500, 'USD', 'US', 'Testville', current_date + 9)$$, tests.uid('rq')),
  '23505', null, 'an identical open request (same title and amount) is blocked');
select ok((select count(*) from public.my_similar_requests('  test ELECTRICITY   bill', 1, 'USD')) >= 1,
  'similar open requests are found for a warning before submitting');
select tests.clear_authentication();
insert into public.bill_documents (request_id, owner_id, storage_path, file_name, mime_type, size_bytes, sha256)
values (tests.uid('live'), tests.uid('rq'), tests.uid('rq') || '/' || tests.uid('live') || '/bill.pdf', 'bill.pdf', 'application/pdf', 1000, repeat('a', 64));
insert into public.bill_documents (request_id, owner_id, storage_path, file_name, mime_type, size_bytes, sha256)
values (tests.uid('dn_live'), tests.uid('dn'), tests.uid('dn') || '/' || tests.uid('dn_live') || '/copy.pdf', 'copy.pdf', 'application/pdf', 1000, repeat('a', 64));
select is((select count(*) from public.admin_audit_logs where action = 'duplicate_document_detected'), 1::bigint,
  'the same file on another request is logged for moderators');
select tests.authenticate_as(tests.uid('admin'));
select is(jsonb_array_length(public.admin_request_signals(tests.uid('dn_live')) -> 'duplicate_documents'), 1,
  'risk signals list duplicate documents');
select tests.clear_authentication();
select tests.authenticate_as(tests.uid('d2'));
select throws_ok($$select public.admin_request_signals(tests.uid('live'))$$, '42501', null, 'risk signals are admin-only');
select tests.clear_authentication();

-- Rate limits -----------------------------------------------------------------------------
select tests.remember('spam', tests.create_user('spam@test.local', 'Busy'));
select tests.authenticate_as(tests.uid('spam'));
insert into public.bill_requests (requester_id, title, summary, story, category, amount, currency, country_code, city, due_date, status)
select tests.uid('spam'), 'Rate limit request ' || n, repeat('x', 40), repeat('y', 130), 'rent', 100 + n, 'USD', 'US', 'Testville', current_date + 9, 'draft'
from generate_series(1, 3) n;
select throws_ok(format($$insert into public.bill_requests (requester_id, title, summary, story, category, amount, currency, country_code, city, due_date, status)
  values (%L, 'Rate limit request 4', repeat('x', 40), repeat('y', 130), 'rent', 104, 'USD', 'US', 'Testville', current_date + 9, 'draft')$$, tests.uid('spam')),
  '54000', null, 'a fourth request in 24 hours is rate-limited');
select tests.clear_authentication();

-- Audited document access -----------------------------------------------------------------
select tests.remember('doc', (select id from public.bill_documents where request_id = tests.uid('live')));
select tests.authenticate_as(tests.uid('admin'));
select is((select file_name from public.admin_open_document(tests.uid('doc'))), 'bill.pdf', 'admins can open a document for review');
select tests.clear_authentication();
select is((select status from public.bill_documents where id = tests.uid('doc')), 'under_review'::public.document_status,
  'opening a document marks it under review');
select is((select count(*) from public.admin_audit_logs where action = 'view_document' and target_id = tests.uid('doc')), 1::bigint,
  'every document view is written to the audit log');
select tests.authenticate_as(tests.uid('d2'));
select throws_ok($$select * from public.admin_open_document(tests.uid('doc'))$$, '42501', null, 'non-admins cannot open documents');
select throws_ok($$select * from public.admin_list_users()$$, '42501', null, 'the user directory is admin-only');
select tests.clear_authentication();
select tests.authenticate_as(tests.uid('admin'));
select is((select email from public.admin_list_users('Donor Two')), 'd2@test.local', 'admins can search users by name');
select tests.clear_authentication();

-- Email outbox: private, idempotent, retried --------------------------------------------
select tests.authenticate_as(tests.uid('rq'));
select is((select count(*) from public.email_outbox), 0::bigint, 'users cannot read the email outbox');
select throws_ok($$select * from public.claim_email_jobs(10)$$, '42501', null, 'clients cannot run the email dispatcher');
select tests.clear_authentication();
select is(public.queue_email(tests.uid('d2'), 'general', 'Hello', 'Body text', '/discover', 'test-key-0001'), true, 'an email can be queued');
select is(public.queue_email(tests.uid('d2'), 'general', 'Hello', 'Body text', '/discover', 'test-key-0001'), false,
  'queuing the same key again does nothing (idempotent)');
update public.profiles set email_notifications = false where id = tests.uid('dn');
select public.queue_email(tests.uid('dn'), 'general', 'Hi', 'Body text', '/discover', 'test-key-0002');
select tests.remember('job', (select id from public.claim_email_jobs(50) where idempotency_key = 'test-key-0001'));
select is((select status from public.email_outbox where idempotency_key = 'test-key-0002'), 'skipped',
  'emails to users who turned them off are skipped');
select public.complete_email_job(tests.uid('job'), false, null, 'Provider timeout');
select ok((select status = 'pending' and attempts = 1 and next_attempt_at > now() from public.email_outbox where id = tests.uid('job')),
  'a failed send is retried later with backoff');
select public.complete_email_job(tests.uid('job'), true, 'provider-123', null);
select is((select status from public.email_outbox where id = tests.uid('job')), 'pending',
  'completing a job that is not being sent does nothing');

select * from finish();
rollback;
