"use server";

import { createHash } from "node:crypto";
import { z } from "zod";
import { dbFailure, isUuid, liveContext, sendQueuedEmailsLater, type LiveResult } from "@/lib/live/server";
import {
  OWN_REQUEST_COLUMNS,
  num,
  ownRowToRequest,
  type DocumentMeta,
  type OwnRequestRow,
  type Pledge,
  type RequestDecision,
} from "@/lib/live/types";
import type { BillRequest } from "@/lib/types";

/*
 * Requester actions on real data. Submission flow:
 *   1. createDraftRequestAction  → bill_requests row with status "draft"
 *   2. the browser uploads each file to bill-documents/{uid}/{requestId}/… (Storage RLS: own folder,
 *      own request; bucket limits: 10 MB, PDF/PNG/JPEG/WebP)
 *   3. attachDocumentAction      → server re-reads the file, checks its real type (magic bytes),
 *      computes SHA-256 (duplicate detection) and records the metadata
 *   4. submitRequestAction       → draft → pending_review (needs ≥1 document)
 *   If anything fails, discardDraftAction removes the files and the draft.
 */

const BUCKET = "bill-documents";
const MAX_BYTES = 10 * 1024 * 1024;

const CATEGORY_IDS = ["medical", "education", "rent", "electricity", "water", "emergency", "other"] as const;
const COUNTRY_CODES = ["US", "GB", "CA", "AU", "IN", "AE", "DE", "FR"] as const;
const CURRENCY_CODES = ["USD", "GBP", "CAD", "AUD", "INR", "AED", "EUR"] as const;

const money = z
  .number({ message: "Enter an amount" })
  .positive("Amount must be greater than zero")
  .max(10_000_000, "That amount is too large")
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "Use at most 2 decimal places");

const dueDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the due date")
  .refine((v) => new Date(v + "T23:59:59Z").getTime() > Date.now() - 86_400_000, "The due date must be in the future")
  .refine((v) => new Date(v + "T00:00:00Z").getTime() < Date.now() + 366 * 86_400_000, "Due date must be within the next 12 months");

const requestFields = z.object({
  title: z.string().trim().min(8, "Title needs at least 8 characters").max(80, "Keep the title under 80 characters"),
  summary: z.string().trim().min(30, "Write at least 30 characters for the summary").max(220, "Keep the summary under 220 characters"),
  story: z.string().trim().min(120, "Share at least 120 characters").max(2500, "Keep your story under 2,500 characters"),
  category: z.enum(CATEGORY_IDS, { message: "Choose the bill category" }),
  amount: money,
  currency: z.enum(CURRENCY_CODES, { message: "Select a currency" }),
  country: z.enum(COUNTRY_CODES, { message: "Select your country" }),
  city: z.string().trim().min(2, "Enter your town or city").max(60, "Keep it under 60 characters"),
  dueDate,
  breakdown: z
    .array(z.object({ label: z.string().trim().min(2, "Describe this item").max(60, "Keep it under 60 characters"), amount: money }))
    .max(8, "Use up to 8 items")
    .default([]),
});

export type NewRequestFields = z.input<typeof requestFields>;

const editFields = requestFields.pick({ title: true, summary: true, story: true, category: true, amount: true, city: true, dueDate: true }).partial();
export type EditRequestFields = z.input<typeof editFields>;

const cents = (v: number) => Math.round(v * 100);
const fixed2 = (v: number) => (cents(v) / 100).toFixed(2);

function firstIssue(error: z.ZodError) {
  const i = error.issues[0];
  return { ok: false as const, error: i?.message ?? "Please check the form.", code: "invalid", field: i?.path?.[0]?.toString() };
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

export interface SimilarRequest {
  id: string;
  title: string;
  status: string;
  amount: number;
  currency: string;
  createdAt: string;
}

/** Soft warning before submitting: your own open requests with the same title or amount. */
export async function similarRequestsAction(input: { title: string; amount: number; currency: string }): Promise<LiveResult<{ items: SimilarRequest[] }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase.rpc("my_similar_requests", {
    p_title: String(input.title ?? "").slice(0, 120),
    p_amount: Number.isFinite(input.amount) ? input.amount : 0,
    p_currency: String(input.currency ?? "").slice(0, 3),
  });
  if (error) return dbFailure(error, "Couldn't check for similar requests.");
  return {
    ok: true,
    items: ((data ?? []) as { id: string; title: string; status: string; amount: number | string; currency: string; created_at: string }[]).map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      amount: num(r.amount),
      currency: r.currency,
      createdAt: r.created_at,
    })),
  };
}

/** Step 1: create the request as a private draft. */
export async function createDraftRequestAction(input: NewRequestFields): Promise<LiveResult<{ id: string }> & { field?: string }> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const parsed = requestFields.safeParse(input);
  if (!parsed.success) return firstIssue(parsed.error);
  const v = parsed.data;
  if (v.breakdown.length > 0 && v.breakdown.reduce((s, b) => s + cents(b.amount), 0) !== cents(v.amount)) {
    return { ok: false, error: "Your itemised lines must add up to the total amount.", code: "invalid", field: "breakdown" };
  }
  const { data, error } = await ctx.supabase
    .from("bill_requests")
    .insert({
      requester_id: ctx.uid,
      title: v.title,
      summary: v.summary,
      story: v.story,
      category: v.category,
      amount: fixed2(v.amount),
      currency: v.currency,
      country_code: v.country,
      city: v.city,
      due_date: v.dueDate,
      breakdown: v.breakdown.map((b) => ({ label: b.label, amount: fixed2(b.amount) })),
      status: "draft",
    })
    .select("id")
    .single();
  if (error || !data) return dbFailure(error, "Couldn't save your request. Please try again.");
  return { ok: true, id: data.id as string };
}

/** Recognises the real file type from its first bytes (never trusts the name or browser type). */
function sniffMime(bytes: Uint8Array): string | null {
  const starts = (sig: number[], offset = 0) => sig.every((b, i) => bytes[offset + i] === b);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"; // RIFF....WEBP
  return null;
}

/** Step 3: verify an uploaded file and record it (with its SHA-256) against the request. */
export async function attachDocumentAction(input: { requestId: string; path: string; fileName: string }): Promise<LiveResult<{ document: DocumentMeta }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const { requestId, path } = input;
  const fileName = String(input.fileName ?? "").replace(/[^\w.\- ()]/g, "_").slice(0, 200) || "document";
  const pathOk = isUuid(requestId) && typeof path === "string" && new RegExp(`^${ctx.uid}/${requestId}/[A-Za-z0-9._-]{1,120}$`).test(path);
  if (!pathOk) return { ok: false, error: "That file location isn't allowed.", code: "invalid" };

  const removeFile = () => ctx.supabase.storage.from(BUCKET).remove([path]);

  // Storage RLS lets the owner read their own folder only.
  const { data: blob, error: dlError } = await ctx.supabase.storage.from(BUCKET).download(path);
  if (dlError || !blob) return { ok: false, error: "We couldn't read the uploaded file. Please upload it again.", code: "upload_missing" };
  if (blob.size <= 0 || blob.size > MAX_BYTES) {
    await removeFile();
    return { ok: false, error: "Files must be smaller than 10 MB.", code: "invalid" };
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const mime = sniffMime(bytes);
  if (!mime) {
    await removeFile();
    return { ok: false, error: "That file isn't a real PDF, PNG, JPEG or WebP. Please upload the original bill.", code: "invalid" };
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const { data, error } = await ctx.supabase
    .from("bill_documents")
    .insert({ request_id: requestId, owner_id: ctx.uid, storage_path: path, file_name: fileName, mime_type: mime, size_bytes: bytes.byteLength, sha256 })
    .select("id, request_id, file_name, mime_type, size_bytes, status, created_at")
    .single();
  if (error || !data) {
    await removeFile();
    return dbFailure(error, "Couldn't attach the document. Please try again.");
  }
  return {
    ok: true,
    document: {
      id: data.id,
      requestId: data.request_id,
      fileName: data.file_name,
      mimeType: data.mime_type,
      sizeBytes: data.size_bytes,
      status: data.status,
      createdAt: data.created_at,
    },
  };
}

/** Step 4: send a draft (or a request that needed more information) to the moderators. */
export async function submitRequestAction(requestId: string): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Request not found.", code: "invalid" };
  const { count } = await ctx.supabase.from("bill_documents").select("id", { count: "exact", head: true }).eq("request_id", requestId);
  if (!count) return { ok: false, error: "Add at least one bill document before submitting.", code: "document_required" };
  const { data, error } = await ctx.supabase
    .from("bill_requests")
    .update({ status: "pending_review" })
    .eq("id", requestId)
    .in("status", ["draft", "needs_info"])
    .select("id");
  if (error) return dbFailure(error, "Couldn't submit your request. Please try again.");
  if (!data?.length) return { ok: false, error: "This request can't be submitted right now.", code: "invalid_state" };
  sendQueuedEmailsLater();
  return { ok: true };
}

/** Removes an unsubmitted draft and its uploaded files (used when a submission fails part-way). */
export async function discardDraftAction(requestId: string): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: true };
  const { data: files } = await ctx.supabase.storage.from(BUCKET).list(`${ctx.uid}/${requestId}`, { limit: 20 });
  if (files?.length) await ctx.supabase.storage.from(BUCKET).remove(files.map((f) => `${ctx.uid}/${requestId}/${f.name}`));
  const { error } = await ctx.supabase.from("bill_requests").delete().eq("id", requestId).eq("status", "draft");
  return error ? dbFailure(error, "Couldn't discard the draft.") : { ok: true };
}

// ---------------------------------------------------------------------------
// Requester dashboard
// ---------------------------------------------------------------------------

export interface MyRequest {
  request: BillRequest;
  isDraft: boolean;
  documents: DocumentMeta[];
  decisions: RequestDecision[];
  pledges: Pledge[];
  savesCount: number;
}

export async function listMyRequestsAction(): Promise<LiveResult<{ items: MyRequest[] }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const sb = ctx.supabase;
  const [reqs, profile, stats, docs, decisions, pledges] = await Promise.all([
    sb.from("bill_requests").select(OWN_REQUEST_COLUMNS).eq("requester_id", ctx.uid).order("created_at", { ascending: false }),
    sb.from("profiles").select("display_name").eq("id", ctx.uid).maybeSingle(),
    sb.rpc("my_request_stats"),
    sb.from("bill_documents").select("id, request_id, file_name, mime_type, size_bytes, status, created_at").eq("owner_id", ctx.uid),
    sb.from("request_decisions").select("id, request_id, decision, reason_code, message, created_at").order("created_at", { ascending: false }),
    sb.from("pledges").select("id, request_id, donor_id, amount, currency, stage, message, created_at").order("created_at", { ascending: false }),
  ]);
  if (reqs.error) return dbFailure(reqs.error, "Couldn't load your requests.");
  const name = (profile.data?.display_name as string | undefined) ?? "You";
  const statRows = (stats.data ?? []) as { request_id: string; interested_count: number | string; saves_count: number | string; pledged_total: number | string; pledgers_count: number | string }[];
  const statMap = new Map(statRows.map((s) => [s.request_id, s]));

  const items: MyRequest[] = ((reqs.data ?? []) as OwnRequestRow[]).map((row) => {
    const s = statMap.get(row.id);
    return {
      request: ownRowToRequest(row, {
        name,
        stats: s ? { interested: num(s.interested_count), pledged: num(s.pledged_total), pledgers: num(s.pledgers_count) } : undefined,
      }),
      isDraft: row.status === "draft",
      savesCount: s ? num(s.saves_count) : 0,
      documents: (docs.data ?? [])
        .filter((d) => d.request_id === row.id)
        .map((d) => ({ id: d.id, requestId: d.request_id, fileName: d.file_name, mimeType: d.mime_type, sizeBytes: d.size_bytes, status: d.status, createdAt: d.created_at })),
      decisions: (decisions.data ?? [])
        .filter((d) => d.request_id === row.id)
        .map((d) => ({ id: d.id, requestId: d.request_id, decision: d.decision, reasonCode: d.reason_code, message: d.message, createdAt: d.created_at })),
      // Donors stay anonymous to requesters: no donor id or name is returned.
      pledges: (pledges.data ?? [])
        .filter((p) => p.request_id === row.id)
        .map((p) => ({ id: p.id, requestId: p.request_id, amount: num(p.amount), currency: p.currency, stage: p.stage, message: p.message, createdAt: p.created_at, mine: false })),
    };
  });
  return { ok: true, items };
}

/** Edits content. The database sends edited requests back to review (guard trigger). */
export async function updateMyRequestAction(requestId: string, patch: EditRequestFields): Promise<LiveResult & { field?: string }> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Request not found.", code: "invalid" };
  const parsed = editFields.safeParse(patch);
  if (!parsed.success) return firstIssue(parsed.error);
  const v = parsed.data;
  const update: Record<string, unknown> = {};
  if (v.title !== undefined) update.title = v.title;
  if (v.summary !== undefined) update.summary = v.summary;
  if (v.story !== undefined) update.story = v.story;
  if (v.category !== undefined) update.category = v.category;
  if (v.city !== undefined) update.city = v.city;
  if (v.dueDate !== undefined) update.due_date = v.dueDate;
  if (v.amount !== undefined) {
    update.amount = fixed2(v.amount);
    update.breakdown = []; // an itemisation no longer matches a changed total
  }
  if (Object.keys(update).length === 0) return { ok: true };
  const { data, error } = await ctx.supabase.from("bill_requests").update(update).eq("id", requestId).select("id");
  if (error) return dbFailure(error, "Couldn't save your changes.");
  if (!data?.length) return { ok: false, error: "Request not found.", code: "not_found" };
  sendQueuedEmailsLater();
  return { ok: true };
}

export async function withdrawMyRequestAction(requestId: string): Promise<LiveResult> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Request not found.", code: "invalid" };
  const { data, error } = await ctx.supabase.from("bill_requests").update({ status: "withdrawn" }).eq("id", requestId).select("id");
  if (error) return dbFailure(error, "Couldn't withdraw this request.");
  if (!data?.length) return { ok: false, error: "Request not found.", code: "not_found" };
  return { ok: true };
}

/** Owner's short-lived preview link for one of their own documents. */
export async function myDocumentUrlAction(documentId: string): Promise<LiveResult<{ url: string }>> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(documentId)) return { ok: false, error: "Document not found.", code: "invalid" };
  const { data: doc } = await ctx.supabase.from("bill_documents").select("storage_path").eq("id", documentId).eq("owner_id", ctx.uid).maybeSingle();
  if (!doc) return { ok: false, error: "Document not found.", code: "not_found" };
  const { data, error } = await ctx.supabase.storage.from(BUCKET).createSignedUrl(doc.storage_path as string, 60);
  if (error || !data?.signedUrl) return { ok: false, error: "Couldn't open the document.", code: "storage" };
  return { ok: true, url: data.signedUrl };
}
