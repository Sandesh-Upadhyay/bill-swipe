"use server";

import { z } from "zod";
import { dbFailure, isUuid, liveContext, sendQueuedEmailsLater, type LiveResult } from "@/lib/live/server";
import { num, publicCardToRequest, type PledgeStage, type PublicCardRow } from "@/lib/live/types";
import type { BillRequest, CategoryId, CountryCode, CurrencyCode, ReportReason, SwipeDirection } from "@/lib/types";

/*
 * Donor actions on real data. Discovery goes through discover_feed() / get_public_request(),
 * which return a fixed, document-free projection and already exclude: unreviewed, flagged and
 * suspended-requester requests, your own requests, and anyone you've blocked (or who blocked you).
 */

const CATEGORY_IDS = ["medical", "education", "rent", "electricity", "water", "emergency", "other"] as const;
const COUNTRY_CODES = ["US", "GB", "CA", "AU", "IN", "AE", "DE", "FR"] as const;

export async function discoverFeedAction(filters: { category?: CategoryId | null; country?: CountryCode | null; includeSwiped?: boolean } = {}): Promise<
  LiveResult<{ items: BillRequest[] }>
> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const category = filters.category && (CATEGORY_IDS as readonly string[]).includes(filters.category) ? filters.category : null;
  const country = filters.country && (COUNTRY_CODES as readonly string[]).includes(filters.country) ? filters.country : null;
  const { data, error } = await ctx.supabase.rpc("discover_feed", {
    p_category: category,
    p_country: country,
    p_include_swiped: Boolean(filters.includeSwiped),
    p_limit: 100,
  });
  if (error) return dbFailure(error, "Couldn't load requests. Please try again.");
  return { ok: true, items: ((data ?? []) as PublicCardRow[]).map(publicCardToRequest) };
}

/** One public request (null when it isn't visible to you: not live, blocked, or your own). */
export async function getPublicRequestAction(requestId: string): Promise<LiveResult<{ request: BillRequest | null }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: true, request: null };
  const { data, error } = await ctx.supabase.rpc("get_public_request", { p_request_id: requestId });
  if (error) return dbFailure(error, "Couldn't load this request.");
  const row = ((data ?? []) as PublicCardRow[])[0];
  return { ok: true, request: row ? publicCardToRequest(row) : null };
}

// ---------------------------------------------------------------------------
// Swipes (one per request; undo = delete) and saves
// ---------------------------------------------------------------------------

export async function swipeAction(requestId: string, direction: SwipeDirection): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId) || (direction !== "left" && direction !== "right")) return { ok: false, error: "Invalid swipe.", code: "invalid" };
  const { error } = await ctx.supabase.from("swipes").insert({ user_id: ctx.uid, request_id: requestId, direction });
  if (error && error.code !== "23505") return dbFailure(error, "Couldn't save your swipe.");
  if (direction === "right") sendQueuedEmailsLater();
  return { ok: true };
}

export async function undoSwipeAction(requestId: string): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Invalid request.", code: "invalid" };
  const { error } = await ctx.supabase.from("swipes").delete().eq("user_id", ctx.uid).eq("request_id", requestId);
  return error ? dbFailure(error, "Couldn't undo that swipe.") : { ok: true };
}

export async function setSavedAction(requestId: string, saved: boolean): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Invalid request.", code: "invalid" };
  if (saved) {
    const { error } = await ctx.supabase.from("saved_requests").insert({ user_id: ctx.uid, request_id: requestId });
    if (error && error.code !== "23505") return dbFailure(error, "Couldn't save this request.");
  } else {
    const { error } = await ctx.supabase.from("saved_requests").delete().eq("user_id", ctx.uid).eq("request_id", requestId);
    if (error) return dbFailure(error, "Couldn't remove this request.");
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Donor dashboard and saved list
// ---------------------------------------------------------------------------

export interface SupportedRequest {
  id: string;
  title: string;
  category: CategoryId;
  amount: number;
  currency: CurrencyCode;
  city: string;
  country: CountryCode;
  dueDate: string;
  /** "active" = still public; others are shown without details. */
  publicStatus: "active" | "completed" | "withdrawn" | "unavailable";
  interested: boolean;
  saved: boolean;
  pledge: { id: string; amount: number; stage: PledgeStage; createdAt: string } | null;
  lastActivityAt: string;
}

export async function mySupportedRequestsAction(): Promise<LiveResult<{ items: SupportedRequest[] }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase.rpc("my_supported_requests");
  if (error) return dbFailure(error, "Couldn't load your activity.");
  type Row = {
    id: string; title: string; category: CategoryId; amount: number | string; currency: CurrencyCode; city: string; country_code: CountryCode;
    due_date: string; public_status: SupportedRequest["publicStatus"]; interested: boolean; saved: boolean;
    pledge_id: string | null; pledge_amount: number | string | null; pledge_stage: PledgeStage | null; pledge_created_at: string | null; last_activity_at: string;
  };
  return {
    ok: true,
    items: ((data ?? []) as Row[]).map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      amount: num(r.amount),
      currency: r.currency,
      city: r.city,
      country: r.country_code,
      dueDate: r.due_date,
      publicStatus: r.public_status,
      interested: r.interested,
      saved: r.saved,
      pledge: r.pledge_id ? { id: r.pledge_id, amount: num(r.pledge_amount), stage: r.pledge_stage as PledgeStage, createdAt: r.pledge_created_at ?? r.last_activity_at } : null,
      lastActivityAt: r.last_activity_at,
    })),
  };
}

/** Saved requests that are still public, as full cards. */
export async function savedRequestsAction(): Promise<LiveResult<{ items: BillRequest[] }>> {
  const feed = await discoverFeedAction({ includeSwiped: true });
  if (!feed.ok) return feed;
  return { ok: true, items: feed.items.filter((r) => r.live?.saved) };
}

// ---------------------------------------------------------------------------
// Pledges — simulated intentions, never payments
// ---------------------------------------------------------------------------

const pledgeSchema = z.object({
  requestId: z.string().refine(isUuid, "Invalid request"),
  amount: z
    .number({ message: "Enter an amount" })
    .positive("Amount must be greater than zero")
    .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "Use at most 2 decimal places"),
  message: z.string().trim().max(280, "Keep your message under 280 characters").optional(),
});

export async function pledgeAction(input: z.input<typeof pledgeSchema>): Promise<LiveResult<{ id: string }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const parsed = pledgeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the amount.", code: "invalid" };
  const { data, error } = await ctx.supabase.rpc("pledge_support", {
    p_request_id: parsed.data.requestId,
    p_amount: Number(parsed.data.amount.toFixed(2)),
    p_message: parsed.data.message || null,
  });
  if (error) return dbFailure(error, "Couldn't record your pledge.");
  sendQueuedEmailsLater();
  return { ok: true, id: data as string };
}

/** Moves your own pledge to "payment_pending" or "cancelled". "paid" is impossible until real payments exist. */
export async function setPledgeStageAction(pledgeId: string, stage: "payment_pending" | "cancelled"): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(pledgeId) || (stage !== "payment_pending" && stage !== "cancelled")) return { ok: false, error: "Invalid pledge update.", code: "invalid" };
  const { error } = await ctx.supabase.rpc("set_pledge_stage", { p_pledge_id: pledgeId, p_stage: stage });
  return error ? dbFailure(error, "Couldn't update your pledge.") : { ok: true };
}

// ---------------------------------------------------------------------------
// Safety: reports and blocks
// ---------------------------------------------------------------------------

const REPORT_REASONS = ["suspicious", "duplicate", "inappropriate", "misleading", "other"] as const;

export async function reportRequestAction(input: { requestId: string; reason: ReportReason; details?: string }): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(input.requestId) || !(REPORT_REASONS as readonly string[]).includes(input.reason)) {
    return { ok: false, error: "Choose a reason for your report.", code: "invalid" };
  }
  const details = String(input.details ?? "").trim().slice(0, 1000);
  const { error } = await ctx.supabase.from("reports").insert({ request_id: input.requestId, reporter_id: ctx.uid, reason: input.reason, details });
  if (error?.code === "23505") return { ok: false, error: "You've already reported this request. Our moderators are reviewing it.", code: "duplicate" };
  return error ? dbFailure(error, "Couldn't send your report.") : { ok: true };
}

export async function blockRequesterAction(requestId: string): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Invalid request.", code: "invalid" };
  const { error } = await ctx.supabase.rpc("block_requester_of", { p_request_id: requestId });
  return error ? dbFailure(error, "Couldn't block this person.") : { ok: true };
}

export interface BlockedUser {
  userId: string;
  name: string;
  blockedAt: string;
}

export async function listBlockedUsersAction(): Promise<LiveResult<{ items: BlockedUser[] }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase.rpc("my_blocked_users");
  if (error) return dbFailure(error, "Couldn't load blocked people.");
  return {
    ok: true,
    items: ((data ?? []) as { user_id: string; display_name: string; blocked_at: string }[]).map((b) => ({ userId: b.user_id, name: b.display_name, blockedAt: b.blocked_at })),
  };
}

export async function unblockUserAction(userId: string): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(userId)) return { ok: false, error: "Invalid user.", code: "invalid" };
  const { error } = await ctx.supabase.from("user_blocks").delete().eq("blocker_id", ctx.uid).eq("blocked_id", userId);
  return error ? dbFailure(error, "Couldn't unblock.") : { ok: true };
}
