import "server-only";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { dispatchPendingEmails } from "@/lib/email/dispatch";

/*
 * Shared plumbing for the Phase 3 Server Actions in src/lib/live/actions/*.
 *
 * Rules (same as Phase 2):
 *  - The acting user always comes from the verified session (getClaims), never from input.
 *  - Every read and write runs as that user, so Row Level Security and the database's guard
 *    triggers / SECURITY DEFINER functions decide what is allowed. Client state is never trusted.
 *  - Database errors are mapped to fixed, friendly messages; raw errors are never returned.
 */

export type LiveFailure = { ok: false; error: string; code?: string };
export type LiveResult<T = object> = ({ ok: true } & T) | LiveFailure;

export const NOT_CONFIGURED: LiveFailure = { ok: false, error: "Accounts aren't available yet. Try the demo instead.", code: "not_configured" };
export const SIGNED_OUT: LiveFailure = { ok: false, error: "Your session has expired. Please log in again.", code: "session_expired" };

export type LiveSupabase = Awaited<ReturnType<typeof createClient>>;

/** Supabase client + verified user id, or a failure to return as-is. */
export async function liveContext(): Promise<{ ok: true; supabase: LiveSupabase; uid: string } | LiveFailure> {
  if (!isSupabaseConfigured) return NOT_CONFIGURED;
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const uid = data?.claims?.sub;
  if (!uid) return SIGNED_OUT;
  return { ok: true, supabase, uid };
}

interface DbError {
  code?: string;
  message?: string;
}

/**
 * Maps a Postgres/PostgREST error to a safe message.
 * Messages from our own guard functions (rate limits, duplicates, validation) are written for
 * users, so they're passed through for those SQLSTATEs; everything else gets the fallback.
 */
export function dbFailure(error: DbError | null | undefined, fallback: string): LiveFailure {
  const code = error?.code;
  const message = error?.message ?? "";
  const friendly = message.length > 0 && message.length <= 200 && !/[{}<>]|violates|relation|column|syntax/i.test(message);
  switch (code) {
    case "54000": // rate limits
    case "23505": // duplicates (our triggers and unique pledges)
    case "22023": // validation raised by our functions
    case "0A000": // e.g. "payments aren't available yet"
      return { ok: false, error: friendly ? message : fallback, code };
    case "23514":
      return { ok: false, error: "Some details aren't valid. Please check the form.", code };
    case "42501":
      return { ok: false, error: "You don't have permission to do that.", code };
    case "P0002":
    case "PGRST116":
      return { ok: false, error: "That item no longer exists.", code };
    default:
      return { ok: false, error: fallback, code };
  }
}

/**
 * Sends any queued notification emails after the response is sent, so actions stay fast.
 * Safe to call often: the dispatcher claims jobs atomically and is a no-op when email
 * isn't configured.
 */
export function sendQueuedEmailsLater() {
  after(async () => {
    try {
      await dispatchPendingEmails({ limit: 20 });
    } catch {
      // Delivery problems are recorded on the outbox rows; never fail the user's action.
    }
  });
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
