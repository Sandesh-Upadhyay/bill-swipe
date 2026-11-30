import "server-only";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL } from "./env";

/**
 * Service-role Supabase client. BYPASSES Row Level Security.
 *
 * Used ONLY by the email dispatcher (src/lib/email/dispatch.ts) to claim jobs from
 * public.email_outbox and look up recipient addresses. Never import it from user-facing
 * actions, and never expose SUPABASE_SECRET_KEY to the browser (no NEXT_PUBLIC_ prefix).
 * Returns null when the key isn't configured; email delivery then simply waits.
 */
export function createServiceClient() {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!SUPABASE_URL || !key) return null;
  return createClient(SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
