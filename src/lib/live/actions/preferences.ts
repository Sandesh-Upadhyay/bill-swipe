"use server";

import { dbFailure, liveContext, type LiveResult } from "@/lib/live/server";

/** Whether notification emails are on for the signed-in user (in-app notifications always appear). */
export async function getEmailPreferenceAction(): Promise<LiveResult<{ enabled: boolean }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase.from("profiles").select("email_notifications").eq("id", ctx.uid).maybeSingle();
  if (error) return dbFailure(error, "Couldn't load your email settings.");
  return { ok: true, enabled: data?.email_notifications !== false };
}

export async function setEmailPreferenceAction(enabled: boolean): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const { error } = await ctx.supabase.from("profiles").update({ email_notifications: Boolean(enabled) }).eq("id", ctx.uid);
  return error ? dbFailure(error, "Couldn't save your email settings.") : { ok: true };
}
