# Security model — BillSwipe v2.0 (Phases 1–3)

## Principles

1. **The database enforces access.** The browser uses only the publishable key; what it can read or write is decided by table grants plus Row Level Security (RLS). Client-side checks are for UX only.
2. **Never trust client-supplied roles.** Admin rights come from `profiles.is_admin`, read inside the database by `public.is_admin()`. No function accepts an admin identity or role as input. The actor for every audited action is `auth.uid()`.
3. **Trusted changes only through server functions.** Moderation, verification, funding progress, account status and audit entries can only change inside `SECURITY DEFINER` functions, which re-check the caller.
4. **Private by default.** Bill documents and their metadata are never public. Previews use short-lived signed URLs.
5. **No real money.** Contributions are simulated, enforced by a CHECK constraint (`is_simulated` must be true).

## Keys

| Key | Where | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser + server | Safe to expose; RLS applies. |
| Secret / service-role key | **Not used in Phase 1** | Bypasses RLS. If ever needed, server-only env var, never `NEXT_PUBLIC_`, never committed. `.env*` files are git-ignored except `.env.example`. |

## Layer 1 — grants

Migration 3 revokes Supabase's default broad privileges from `anon`/`authenticated` on every table, function and sequence (including future ones via default privileges), then grants back only what's needed:

- **Column-level grants** limit writes: e.g. users may update only `display_name, bio, country_code, avatar_path, active_mode, onboarded` on their profile, so `is_admin` and `status` can't even be attempted. Request inserts/updates exclude funding, moderation, verification and `is_demo` columns.
- `profiles.is_admin` isn't readable by API roles at all (use the `is_admin()` RPC).
- `contributions`, `verification_reviews`, `admin_audit_logs`: read-only to clients; writes happen via functions.
- Internal functions (`record_audit_event`, `notify_user`, …) aren't executable by API roles.

## Layer 2 — RLS policies (one per operation)

| Table | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| profiles | own, admin, or authors of discoverable requests (anon: limited columns, public authors only) | none (trigger creates) | own (permitted columns) | none |
| bill_requests | discoverable (anon/auth), own, admin | own; status draft/pending only | own (guard trigger limits changes) | own, unpublished only |
| bill_documents | owner, admin | owner, own request only | none | owner, while unreviewed |
| swipes | own | own, discoverable, not own request | none | own (undo) |
| saved_requests | own | own, discoverable | none | own |
| contributions | donor, request owner, admin | none (RPC) | none (RPC) | none |
| verification_reviews | admin | none (RPC) | none (RPC) | none |
| notifications | own | none (server functions) | own (`read_at` only) | own |
| reports | reporter, admin | own, open, not own request | none (RPC) | none |
| admin_audit_logs | admin | none (functions) | none (append-only trigger) | none |
| bill_partners | active (or admin) | admin | admin | admin |

"Discoverable" = `status = active` and `verification_status = verified` and not flagged and the requester isn't suspended.

## Layer 3 — guard triggers

Even within what grants and RLS allow, triggers block privileged changes from the `anon`/`authenticated` roles:

- **profiles:** `is_admin`, `status`, `id`, `created_at` can't change.
- **bill_requests:**
  - New requests are forced to `pending` verification, zero funding, unflagged, `is_demo = false`.
  - Owners can't change status except to submit, resubmit or withdraw.
  - Any content edit sends the request back to `pending_review`.
  - Completed, rejected and withdrawn requests are locked.
- **bill_documents:** new metadata is forced to `uploaded`; existing metadata can't be edited.
- **verification_reviews:** a reviewer can never review their own request (also checked in every admin function).
- **admin_audit_logs:** UPDATE and DELETE always fail, for everyone.

Trusted context is detected with `current_user`: inside a `SECURITY DEFINER` function (owned by `postgres`), or for the service role, the guards step aside.

## SECURITY DEFINER practices

Every definer function:
- sets `search_path = ''` and schema-qualifies every object
- derives the actor from `auth.uid()`
- starts by checking authorization (`require_admin()` or ownership)
- validates inputs (amount precision, allowed statuses, required reasons)

Execute privileges are granted explicitly per function.

## Admin access

- Granted only by the database owner (SQL Editor or a migration): `update public.profiles set is_admin = true where id = …`. Users can't grant it: there's no column grant, and the guard trigger and RLS would block it anyway. Sign-up metadata is ignored.
- Suspended admins lose admin rights immediately (`is_admin()` requires `status = 'active'`).
- Admins can't review or decide their own requests, review their own documents, or change their own account status.
- Server code checks admin rights with `currentUserIsAdmin()` (`src/lib/supabase/documents.ts`), which calls the `is_admin` RPC; it never trusts client state.

## Storage

| Bucket | Public | Limit | Types | Write | Read |
|---|---|---|---|---|---|
| `bill-documents` | **No** | 10 MB | PDF, PNG, JPEG, WebP | owner, into `{uid}/{own request id}/` only | owner; admins via `is_admin()` |
| `verification-evidence` | **No** | 10 MB | PDF, images | admins | admins |
| `avatars` | Yes | 2 MB | PNG, JPEG, WebP | owner, own folder | everyone |

- Bill documents can't be overwritten (no UPDATE policy). Upload a new file instead.
- Previews must use `createBillDocumentSignedUrl()` (60-second signed URLs). Never `getPublicUrl()` for financial documents.
- Size and MIME limits are enforced by the Storage API from the bucket settings. Policies additionally check file extensions and folder ownership. `validateBillDocument()` gives users early feedback.

## Authentication (Phase 2)

- **Server-verified identity.** Every server decision uses `supabase.auth.getClaims()` (JWT signature + expiry checked), never `getSession()` or client state. Admin and account status are read from the database (`is_admin()`, `profiles.status`).
- **Enforcement layers.**
  - `src/proxy.ts` refreshes sessions and does an optimistic redirect for protected paths.
  - `RouteGuard` (a server component in each protected layout) is the real check. It redirects anonymous users, blocks suspended accounts, and requires `is_admin()` for `/admin`.
  - RLS protects the data itself.
- **Server Actions** (`src/app/auth/actions.ts`):
  - re-validate all input with zod
  - take the user ID only from the verified session
  - update profiles only through RLS (own row, permitted columns)
- **No account enumeration.** Sign-up, resend and password reset show the same message whether or not an email is registered.
- **Open-redirect protection.** `safeNextPath()` allows only same-origin paths. It rejects absolute URLs, `//host`, backslashes, encoded variants, control characters and `/auth/*` loops. It's unit-tested, and the callbacks always redirect on the app's own origin.
- **Callbacks.** `/auth/callback` exchanges one-time codes (PKCE); `/auth/confirm` verifies token hashes. Provider errors are mapped to fixed messages, so raw provider text is never shown.
- **Cookies.**
  - Auth tokens live only in Supabase's cookies.
  - `bs_remember` (httpOnly) makes them session-only when "Keep me signed in" is off.
  - `bs_demo` marks a demo session and grants nothing beyond rendering demo pages.
  - A real session always replaces a demo one.
- **LocalStorage.** For real accounts it holds display info only, with no email or tokens. Demo data stays fictional.
- **Suspension.** Login is refused for suspended accounts, and protected pages show a suspension screen. Database functions already block suspended users from submitting or contributing.
- **Admin can't be self-granted.** Not at sign-up (metadata is ignored), not by profile edits (no column grant, guard trigger), not by URL or client state.
- **No secrets in code or logs.** Only the publishable key is used. Passwords, tokens and session values are never logged or returned by actions.

## Core loop (Phase 3)

- **Blocking.** `user_blocks` + `can_interact_with_request()`: a block hides each user's requests from the other and
  stops swipes, saves and pledges in both directions (enforced in RLS policies and RPCs). Users can't see who blocked them.
- **Rate limits** (trigger, SQLSTATE 54000): 3 requests/day and 5 open requests per user; 5 documents per request and
  20 uploads/day; 10 reports/day; 20 pledges/day; 50 blocks/day.
- **Duplicates.** An identical open request (same title + amount) is rejected; similar ones trigger a warning before
  submitting. Each document's SHA-256 is computed **on the server** from the stored file (whose real type is checked by
  its magic bytes); the same file on another request is logged for moderators and shown in review "signals".
- **Decisions.** `admin_decide_request` requires a passing three-check review to approve, and a reason code plus an
  8+ character message to reject or request more information. Every decision is written to `request_decisions`
  (append-only, even for the database owner) and to the audit log. Requests with a decision history can't be deleted.
- **Document preview.** `admin_open_document()` checks admin rights, forbids opening your own document, writes a
  `view_document` audit entry and returns the path; the server signs a 60-second URL (Storage RLS re-checks `is_admin()`).
- **Discovery projection.** `discover_feed()` / `get_public_request()` return a fixed column list: no documents,
  moderation notes, emails or requester ids. Only active, moderator-approved, unflagged requests from active users.
- **Pledges, not payments.** `pledges.is_simulated` must be true and `stage = 'paid'` is blocked by a CHECK
  constraint until a real, audited payment integration exists. Pledges never change `amount_raised`. Clients can no
  longer call the Phase 1 simulated-contribution RPCs.
- **Notifications.** Created only by SECURITY DEFINER functions, idempotent per `dedupe_key`. Emails go through
  `email_outbox` (unique idempotency key; retries with backoff; statuses pending/sending/sent/failed/skipped).
  Only the service role can claim or complete email jobs; admins can read delivery status. The service-role key is
  used only by `src/lib/email/dispatch.ts`, server-side.
- **Function privileges.** Every function created in migration 6 is explicitly revoked from `public`, `anon` and
  `authenticated`, then granted only where needed (new functions are otherwise executable by PUBLIC by default).

## Testing

`supabase/tests/database/` holds 190 assertions in 7 files (06 covers Phase 2 profiles; 07 covers the Phase 3 core loop), plus `tests/unit/auth-helpers.test.ts` for redirect and cookie safety. Together they cover:
- unauthorised access as anon and as other users
- ownership
- column-grant and guard-trigger bypass attempts
- admin authorisation and self-review prevention
- the verification workflow
- the append-only audit log
- simulated-contribution rules
- duplicate swipe prevention
- private storage access

Run them with `pnpm db:test` (local Supabase) or `pnpm db:test:local` (no Docker). See SUPABASE_SETUP.md.

## Known limits (to address in later phases)

- **Rate limiting:** no rate limiting on reports, swipes or sign-ups beyond Supabase Auth's built-in limits.
- **Email delivery:** Supabase's built-in email service only reaches project team members. Configure custom SMTP before launch.
- **Self-service:** email change and account deletion aren't self-service yet.
- **Duplicate detection:** document hashes (`sha256`) are stored if the client provides them; server-side hashing and duplicate detection come in Phase 4.
- **Realtime:** not enabled for any table. If enabled later, its authorization follows RLS and should be reviewed then.
