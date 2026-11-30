# BillSwipe v2.0 — Phase 3 completion report: the core loop on real data

**Status:** implemented and verified locally. **Not committed, not deployed, and migration 6 is not applied to any
Supabase project yet.** Awaiting approval. Payment integrations and growth features have not been started.

## 1. Phase 2 verification (before Phase 3)

| Check | Result |
|---|---|
| Real sign-up, login, confirmation emails, Google sign-in | ✅ Confirmed by the owner on the live site |
| Admin access + admin landing on `/admin` | ✅ Confirmed by the owner (after fixing the SQL email typo) |
| Admin-landing change committed and pushed | ✅ `8d0a4ad` on `master` |
| Protected routes redirect signed-out visitors | ✅ Checked locally and on the live site (`/discover`, `/dashboard`, `/admin` → `/login?next=…`) |
| Server-side admin authorization | ✅ Signed-out `is_admin()` returns false; `/admin` is gated by `RouteGuard` + database checks; DB tests |
| Profile creation, donor/requester switching | ✅ Covered by DB tests (`06_auth_profiles`); not re-clicked by hand in this phase |

## 2. Database migration

`supabase/migrations/20261129000001_core_loop.sql` (migration 6). Inspected migrations 1–5 first; builds on them.

| Area | What it adds |
|---|---|
| Blocking | `user_blocks` table (no self-blocks, unique pair), `is_blocked_between()`, `can_interact_with_request()`; swipe/save policies and pledges respect blocks in both directions; `block_requester_of()`, `my_blocked_users()` |
| Rate limits | Trigger (SQLSTATE 54000): 3 requests/day, 5 open requests, 5 documents/request, 20 uploads/day, 10 reports/day, 50 blocks/day; 20 pledges/day in the RPC |
| Duplicates | Identical open request (same title + amount) rejected; `my_similar_requests()` for a pre-submit warning; same document hash on another request logged to the audit log (`duplicate_document_detected`) |
| Decisions | `request_decisions` (append-only, even for the DB owner) with reason codes; `admin_decide_request` now requires a reason + 8-char message for reject / request-info, and records every decision; requests with decision history can't be deleted |
| Document preview | `admin_open_document()`: admin-only, not your own document, audited (`view_document`), moves "uploaded" → "under_review" |
| Admin helpers | `admin_request_signals()` (duplicate docs, similar requests, reports, requester stats), `admin_list_users()` (with email, admin-only); `admin_resolve_report()` now thanks the reporter |
| Notifications | `notifications.kind` + `dedupe_key` (idempotent); `notify()`; triggers for "request received" and donor interest; approval / rejection / needs-info / pledge notifications |
| Email outbox | `email_outbox` (unique idempotency key, status pending/sending/sent/failed/skipped, attempts, backoff 1m→5m→30m→2h→12h, last error, provider id); `claim_email_jobs()` / `complete_email_job()` for the service role only; per-user `profiles.email_notifications` |
| Pledges | `pledges` table: stages committed → payment_pending → cancelled; `paid` blocked by a CHECK constraint; `is_simulated` must be true; `pledge_support()`, `set_pledge_stage()`; never changes `amount_raised` |
| Reads | `discover_feed()`, `get_public_request()` (fixed, document-free projection), `my_supported_requests()`, `my_request_stats()` |
| Closed | Phase 1 `record_simulated_contribution` / `set_commitment_status` revoked from clients (they inflated `amount_raised`) |
| Privileges | Every new function explicitly revoked from `public`/`anon`/`authenticated`, then granted only where needed |

## 3. Application changes

**Server (new):**
- `src/lib/live/server.ts`: shared context, friendly error mapping, sends queued emails after the response
- `src/lib/live/types.ts`: row types and mappers
- `src/lib/live/actions/requests.ts`, `discover.ts`, `admin.ts` and `preferences.ts`: the Server Actions
- `src/lib/email/dispatch.ts`: Resend sender with idempotency keys, retries and permanent-failure detection
- `src/lib/supabase/service.ts`: service-role client, server-only, used only by the email dispatcher
- `src/app/api/notifications/dispatch/route.ts`: email retry endpoint, protected by `CRON_SECRET`
- `vercel.json`: daily cron for the retry sweep

**Screens (live mode for real accounts; demo mode unchanged):**
- **Submit** (`submit-wizard.tsx`, `schema.ts`, `live-document-step.tsx`, `live-upload.ts`):
  - Creates a draft, uploads 1–5 private files directly to Storage, then the server verifies each file's real type (magic bytes) and computes its SHA-256 before submitting.
  - Shows a warning about similar requests.
  - Removes the draft and its files if anything fails part-way.
- **Requester dashboard** (`live-requester.tsx`, `status-tracker.tsx`, `timeline.tsx`, `edit-request-dialog.tsx`, `requester-welcome.tsx`, `dashboard/requester/page.tsx`):
  - Real statuses and the decision history with reasons and messages.
  - Pledges from anonymous donors, plus counts of interested donors and saves.
  - Your own documents, with 60-second view links.
  - Edit (sends the request back to review), add documents and resubmit, withdraw, and discard drafts.
- **Discover, detail, pledges, safety:**
  - Files: `discover-feed.tsx`, `use-live-deck.ts`, `swipe-card.tsx`, `story-sheet.tsx`, `discover-filters.tsx`, `request-card.tsx`, `money.tsx`, `request-detail.tsx`, `live-request-detail.tsx`, `contribute-dialog.tsx`, `pledge-dialog.tsx`, `safety-actions.tsx`, `live-mode.ts`.
  - Live feed with swipes (instant, rolled back on error), undo, saves, pledges (Pledged / Payment pending / Cancelled), reports and blocks.
- **Saved** (`saved/page.tsx`, `live-saved-view.tsx`) and the **donor dashboard** (`live-donor-dashboard.tsx`, `dashboard/donor/page.tsx`): Interested, Saved and Pledges, with totals per currency and a blocked-people card.
- **Admin** (`src/app/admin/*`, `src/components/admin/live/*`, `admin-shell.tsx`, `request-detail-drawer.tsx`):
  - Verification queue and all-requests table.
  - Review drawer:
    - audited document preview
    - three-check review
    - approve, only after a passing review
    - reject or request info, with a reason and a message
    - immutable decision history
    - risk signals
    - flag and unflag
    - blocks reviewing your own request
  - Reports, users (suspend or reactivate), a readable audit log, overview counts, email delivery status and real analytics.
  - Pages that have no live data yet say so.
- **Shared:**
  - Live header bell (`notifications-menu.tsx`).
  - Email on/off switch and live blocked-users list (`settings-cards.tsx`, `profile/page.tsx`).
  - "Moderator-reviewed" badge state (`badges.tsx`, `lib/types.ts`).

**Docs and config:** `SUPABASE_SETUP.md` §8 (environments, migration 6, email), `SECURITY.md` "Core loop" section,
`.env.example` (server-only secrets), `package.json` (low-memory `db:test:local`).

## 4. Tests and results

| Check | Result |
|---|---|
| Database tests (`pnpm db:test:local`) | ✅ **190/190** (135 existing + 55 new in `07_core_loop.test.sql`; tests 02 and 03 updated for the new behaviour) |
| Unit tests (`pnpm test:unit`) | ✅ 7/7 |
| Type-check (`tsc --noEmit`) | ✅ 0 errors |
| Lint (`eslint src`) | ✅ 0 errors (8 known `react-hook-form` "incompatible library" warnings) |
| Production build (`next build`) | ✅ 35 routes |
| Secrets in browser bundle | ✅ None (only help text naming the variables) |
| Demo mode in the browser | ✅ Discover, swipe, donor dashboard, Saved |

The new DB tests cover, with separate requester, donor, second-donor, admin and "spammer" users:
- **Discovery:** visibility rules, and signed-out visitors can't call the feed.
- **Blocking:** works in both directions, and users can't see who blocked them.
- **Interest notifications:** idempotent, even after undo and re-swipe.
- **Pledges:**
  - one active pledge per donor
  - amount limits
  - "paid" is impossible
  - no direct edits
  - stage transitions
  - pledges never change `amount_raised`
  - notifications say "not a payment"
- **Decisions:** reason codes, an append-only history, approval and rejection emails queued, and who can read decisions.
- **Duplicates:** identical requests rejected, similar ones found, document hashes matched and admin signals.
- **Rate limits.**
- **Audited document opening.**
- **Admin-only functions.**
- **Email outbox:**
  - private to users
  - only the server can run the dispatcher
  - idempotent
  - skips users who turned emails off
  - retries with backoff
  - completing a job twice does nothing

**Not tested end to end:** the full real-account browser flow (requester submits → admin reviews → donor discovers,
pledges, reports, blocks → notifications/emails). That needs a development Supabase project with migration 6 and
three test accounts, and I'm not permitted to sign in to your Supabase. Checklist in §6.

## 5. Known limitations

- **No payments.** Pledges are intentions only, and "Paid" stays impossible until a real, audited payment integration exists.
- **Email sending needs setup.** It needs the four server secrets (§6). The retry sweep runs once a day on Vercel's free plan, so failed emails are retried after the next user action or at the daily run.
- **List limits.** Discover, Saved and Interested load up to 100 requests. Admin lists load up to 300–500 items, with no paging.
- **Admin pledge view missing.** Admins can't see pledge totals per request yet; the admin "Pledges" page says it isn't connected.
- **Categories and Settings admin pages** aren't stored in the database yet, so they're marked as not live.
- **Requester status history.** There are no timestamps for edits and resubmissions; the timeline uses created, decision and published dates.
- **Requester limits:**
  - a single uploaded document can't be deleted
  - drafts can't be edited, only discarded
  - currency and country can't be changed after submission
- **Your own request page.** A requester can't open their own request at `/requests/[id]`; they're sent to their dashboard.
- **Discover undo** only covers swipes made in the current visit, and there's no "start over" for real accounts.
- **Document fingerprints are best effort.** The hash is computed on the server from the stored file, but a determined user could bypass detection by changing the file slightly.

## 6. Manual setup required (owner)

1. **Create a development Supabase project** (e.g. `billswipe-dev`). Today localhost and production share one project.
2. **Apply migrations 1–6 to the dev project**, in order, then point `.env.local` at it.
3. **Create separate test accounts in dev only:** requester, donor, and admin (grant admin with the SQL in `SUPABASE_SETUP.md` §5). Never use production accounts for testing, and never run `seed.sql` against production.
4. **Run the manual flow:**
   - requester submits with a document
   - admin previews the document, records a review, then: requests more info → requester edits/resubmits → admin approves
   - donor sees the request, swipes, saves, pledges (and moves it to payment pending), reports, then blocks
   - a second request gets rejected with a reason
   - check notifications, both dashboards and the audit log
   - try a duplicate submission and a 4th submission in one day
5. **Set up email (optional):**
   - verify a sending domain in Resend
   - set `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `EMAIL_FROM` and `CRON_SECRET` in Vercel (and in `.env.local` only if testing email locally)
6. **Go to production** only after the dev checks pass:
   - apply migration 6 to production (dry-run first)
   - merge `master` → `main` to deploy
