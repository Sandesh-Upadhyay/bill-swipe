"use server";

import { dbFailure, isUuid, liveContext, sendQueuedEmailsLater, type LiveFailure, type LiveResult, type LiveSupabase } from "@/lib/live/server";
import {
  DECISION_REASONS,
  OWN_REQUEST_COLUMNS,
  num,
  ownRowToRequest,
  type DecisionReason,
  type DocumentMeta,
  type OwnRequestRow,
  type RequestDecision,
} from "@/lib/live/types";
import type { BillRequest, ReportReason, VerificationCheckStatus } from "@/lib/types";

/*
 * Moderator actions on real data. Each one:
 *  - confirms the caller is an active admin with the database's is_admin() (never client state), and
 *  - performs privileged changes only through SECURITY DEFINER functions that re-check admin rights,
 *    forbid self-review, and write to the append-only audit log.
 * Private documents are opened through admin_open_document() (audited) and a 60-second signed URL.
 */

const FORBIDDEN: LiveFailure = { ok: false, error: "Administrator access required.", code: "forbidden" };

async function adminContext(): Promise<{ ok: true; supabase: LiveSupabase; uid: string } | LiveFailure> {
  const ctx = await liveContext();
  if (!ctx.ok) return ctx;
  const { data } = await ctx.supabase.rpc("is_admin");
  return data === true ? ctx : FORBIDDEN;
}

export interface AdminRequestRow {
  request: BillRequest;
  rawStatus: OwnRequestRow["status"];
  requesterName: string;
  documentCount: number;
  openReports: number;
}

/** Requests for the moderation lists. `scope` "queue" = awaiting review. Drafts are never shown. */
export async function adminListRequestsAction(scope: "queue" | "all" = "queue"): Promise<LiveResult<{ items: AdminRequestRow[] }>> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  let query = ctx.supabase.from("bill_requests").select(OWN_REQUEST_COLUMNS).neq("status", "draft").order("created_at", { ascending: scope === "queue" }).limit(300);
  if (scope === "queue") query = query.in("status", ["pending_review", "needs_info"]);
  const { data, error } = await query;
  if (error) return dbFailure(error, "Couldn't load requests.");
  const rows = (data ?? []) as OwnRequestRow[];
  const ids = rows.map((r) => r.id);
  const requesterIds = [...new Set(rows.map((r) => r.requester_id))];
  const [profiles, docs, reports] = await Promise.all([
    requesterIds.length ? ctx.supabase.from("profiles").select("id, display_name").in("id", requesterIds) : Promise.resolve({ data: [] as { id: string; display_name: string }[] }),
    ids.length ? ctx.supabase.from("bill_documents").select("request_id").in("request_id", ids) : Promise.resolve({ data: [] as { request_id: string }[] }),
    ids.length ? ctx.supabase.from("reports").select("request_id").eq("status", "open").in("request_id", ids) : Promise.resolve({ data: [] as { request_id: string }[] }),
  ]);
  const names = new Map((profiles.data ?? []).map((p) => [p.id as string, p.display_name as string]));
  const countBy = (list: { request_id: string }[] | null) => {
    const m = new Map<string, number>();
    for (const x of list ?? []) m.set(x.request_id, (m.get(x.request_id) ?? 0) + 1);
    return m;
  };
  const docCounts = countBy(docs.data as { request_id: string }[] | null);
  const reportCounts = countBy(reports.data as { request_id: string }[] | null);
  return {
    ok: true,
    items: rows.map((row) => {
      const name = names.get(row.requester_id) ?? "Unknown";
      return {
        request: ownRowToRequest(row, { name }),
        rawStatus: row.status,
        requesterName: name,
        documentCount: docCounts.get(row.id) ?? 0,
        openReports: reportCounts.get(row.id) ?? 0,
      };
    }),
  };
}

export interface AdminReview {
  id: string;
  reviewerName: string;
  identity: VerificationCheckStatus;
  document: VerificationCheckStatus;
  recipient: VerificationCheckStatus;
  decision: string | null;
  notes: string | null;
  createdAt: string;
}

export interface RequestSignals {
  duplicateDocuments: { requestId: string; title: string; status: string; sameRequester: boolean }[];
  similarRequests: { requestId: string; title: string; status: string; sameRequester: boolean }[];
  openReports: number;
  documentCount: number;
  requester: { accountAgeDays: number; status: string; totalRequests: number; rejectedRequests: number; blockedByCount: number } | null;
}

export interface AdminRequestDetail {
  request: BillRequest;
  rawStatus: OwnRequestRow["status"];
  requester: { id: string; name: string; email: string | null; status: string };
  documents: DocumentMeta[];
  reviews: AdminReview[];
  decisions: RequestDecision[];
  reports: { id: string; reason: ReportReason; details: string; status: string; createdAt: string }[];
  signals: RequestSignals;
  isOwnRequest: boolean;
}

export async function adminRequestDetailAction(requestId: string): Promise<LiveResult<{ detail: AdminRequestDetail }>> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Request not found.", code: "invalid" };
  const sb = ctx.supabase;
  const { data: row, error } = await sb.from("bill_requests").select(OWN_REQUEST_COLUMNS).eq("id", requestId).maybeSingle();
  if (error) return dbFailure(error, "Couldn't load this request.");
  if (!row) return { ok: false, error: "Request not found.", code: "not_found" };
  const r = row as OwnRequestRow;
  const [profile, users, docs, reviews, decisions, reports, signals] = await Promise.all([
    sb.from("profiles").select("id, display_name, status").eq("id", r.requester_id).maybeSingle(),
    sb.rpc("admin_list_users", { p_search: null, p_limit: 500 }),
    sb.from("bill_documents").select("id, request_id, file_name, mime_type, size_bytes, status, created_at").eq("request_id", requestId).order("created_at"),
    sb.from("verification_reviews").select("id, reviewer_id, identity_check, document_check, recipient_check, decision, notes, created_at").eq("request_id", requestId).order("review_seq", { ascending: false }),
    sb.from("request_decisions").select("id, request_id, decision, reason_code, message, created_at").eq("request_id", requestId).order("created_at", { ascending: false }),
    sb.from("reports").select("id, reason, details, status, created_at").eq("request_id", requestId).order("created_at", { ascending: false }),
    sb.rpc("admin_request_signals", { p_request_id: requestId }),
  ]);
  const userRows = (users.data ?? []) as { id: string; display_name: string; email: string | null }[];
  const emailFor = new Map(userRows.map((u) => [u.id, u.email]));
  const nameFor = new Map(userRows.map((u) => [u.id, u.display_name]));
  const name = (profile.data?.display_name as string | undefined) ?? "Unknown";
  const s = (signals.data ?? {}) as Record<string, unknown>;
  const mapList = (v: unknown) =>
    ((v as { request_id: string; title: string; status: string; same_requester: boolean }[] | undefined) ?? []).map((x) => ({
      requestId: x.request_id,
      title: x.title,
      status: x.status,
      sameRequester: x.same_requester,
    }));
  const rq = s.requester as Record<string, number | string> | undefined;
  return {
    ok: true,
    detail: {
      request: ownRowToRequest(r, { name }),
      rawStatus: r.status,
      requester: { id: r.requester_id, name, email: emailFor.get(r.requester_id) ?? null, status: (profile.data?.status as string) ?? "active" },
      documents: (docs.data ?? []).map((d) => ({ id: d.id, requestId: d.request_id, fileName: d.file_name, mimeType: d.mime_type, sizeBytes: d.size_bytes, status: d.status, createdAt: d.created_at })),
      reviews: (reviews.data ?? []).map((v) => ({
        id: v.id,
        reviewerName: nameFor.get(v.reviewer_id) ?? "Moderator",
        identity: v.identity_check,
        document: v.document_check,
        recipient: v.recipient_check,
        decision: v.decision,
        notes: v.notes,
        createdAt: v.created_at,
      })),
      decisions: (decisions.data ?? []).map((d) => ({ id: d.id, requestId: d.request_id, decision: d.decision, reasonCode: d.reason_code, message: d.message, createdAt: d.created_at })),
      reports: (reports.data ?? []).map((x) => ({ id: x.id, reason: x.reason, details: x.details, status: x.status, createdAt: x.created_at })),
      signals: {
        duplicateDocuments: mapList(s.duplicate_documents),
        similarRequests: mapList(s.similar_requests),
        openReports: num(s.open_reports as number),
        documentCount: num(s.document_count as number),
        requester: rq
          ? {
              accountAgeDays: num(rq.account_age_days),
              status: String(rq.status),
              totalRequests: num(rq.total_requests),
              rejectedRequests: num(rq.rejected_requests),
              blockedByCount: num(rq.blocked_by_count),
            }
          : null,
      },
      isOwnRequest: r.requester_id === ctx.uid,
    },
  };
}

/** Audited, short-lived (60 s) link to a private bill document. */
export async function adminDocumentUrlAction(documentId: string): Promise<LiveResult<{ url: string; fileName: string; mimeType: string; expiresIn: number }>> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(documentId)) return { ok: false, error: "Document not found.", code: "invalid" };
  const { data, error } = await ctx.supabase.rpc("admin_open_document", { p_document_id: documentId });
  const doc = ((data ?? []) as { storage_path: string; file_name: string; mime_type: string }[])[0];
  if (error || !doc) return dbFailure(error, "Couldn't open this document.");
  const signed = await ctx.supabase.storage.from("bill-documents").createSignedUrl(doc.storage_path, 60);
  if (signed.error || !signed.data?.signedUrl) return { ok: false, error: "Couldn't create a preview link.", code: "storage" };
  return { ok: true, url: signed.data.signedUrl, fileName: doc.file_name, mimeType: doc.mime_type, expiresIn: 60 };
}

export async function adminRecordReviewAction(input: {
  requestId: string;
  identity: VerificationCheckStatus;
  document: VerificationCheckStatus;
  recipient: VerificationCheckStatus;
  notes?: string;
}): Promise<LiveResult> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  const states = ["pending", "passed", "failed"];
  if (!isUuid(input.requestId) || ![input.identity, input.document, input.recipient].every((x) => states.includes(x))) {
    return { ok: false, error: "Invalid review.", code: "invalid" };
  }
  const { error } = await ctx.supabase.rpc("admin_record_review", {
    p_request_id: input.requestId,
    p_identity: input.identity,
    p_document: input.document,
    p_recipient: input.recipient,
    p_notes: String(input.notes ?? "").trim().slice(0, 2000) || null,
  });
  return error ? dbFailure(error, "Couldn't save the review.") : { ok: true };
}

export async function adminDecideAction(input: {
  requestId: string;
  decision: "approve" | "reject" | "request_info";
  message?: string;
  reason?: DecisionReason;
}): Promise<LiveResult> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(input.requestId) || !["approve", "reject", "request_info"].includes(input.decision)) {
    return { ok: false, error: "Invalid decision.", code: "invalid" };
  }
  const message = String(input.message ?? "").trim().slice(0, 1000);
  if (input.decision !== "approve") {
    if (message.length < 8) return { ok: false, error: "Tell the requester why, in at least 8 characters.", code: "invalid" };
    if (!input.reason || !DECISION_REASONS.some((r) => r.value === input.reason)) return { ok: false, error: "Choose a reason.", code: "invalid" };
  }
  const { error } = await ctx.supabase.rpc("admin_decide_request", {
    p_request_id: input.requestId,
    p_decision: input.decision,
    p_message: message || null,
    p_reason_code: input.decision === "approve" ? null : input.reason,
  });
  if (error) return dbFailure(error, "Couldn't save the decision.");
  sendQueuedEmailsLater();
  return { ok: true };
}

export async function adminSetFlagAction(requestId: string, flagged: boolean, reason?: string): Promise<LiveResult> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(requestId)) return { ok: false, error: "Invalid request.", code: "invalid" };
  const { error } = await ctx.supabase.rpc("admin_set_flag", { p_request_id: requestId, p_flagged: flagged, p_reason: String(reason ?? "").slice(0, 500) || null });
  return error ? dbFailure(error, "Couldn't update the flag.") : { ok: true };
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export interface AdminReport {
  id: string;
  requestId: string;
  requestTitle: string;
  reporterName: string;
  reason: ReportReason;
  details: string;
  status: "open" | "resolved" | "dismissed";
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export async function adminListReportsAction(): Promise<LiveResult<{ items: AdminReport[] }>> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase
    .from("reports")
    .select("id, request_id, reporter_id, reason, details, status, resolution_note, created_at, resolved_at")
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) return dbFailure(error, "Couldn't load reports.");
  const rows = data ?? [];
  const reqIds = [...new Set(rows.map((r) => r.request_id as string))];
  const userIds = [...new Set(rows.map((r) => r.reporter_id as string))];
  const [reqs, users] = await Promise.all([
    reqIds.length ? ctx.supabase.from("bill_requests").select("id, title").in("id", reqIds) : Promise.resolve({ data: [] as { id: string; title: string }[] }),
    userIds.length ? ctx.supabase.from("profiles").select("id, display_name").in("id", userIds) : Promise.resolve({ data: [] as { id: string; display_name: string }[] }),
  ]);
  const titles = new Map((reqs.data ?? []).map((r) => [r.id as string, r.title as string]));
  const names = new Map((users.data ?? []).map((u) => [u.id as string, u.display_name as string]));
  return {
    ok: true,
    items: rows.map((r) => ({
      id: r.id,
      requestId: r.request_id,
      requestTitle: titles.get(r.request_id) ?? "Request",
      reporterName: names.get(r.reporter_id) ?? "Member",
      reason: r.reason,
      details: r.details,
      status: r.status,
      resolutionNote: r.resolution_note,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
    })),
  };
}

export async function adminResolveReportAction(reportId: string, status: "resolved" | "dismissed", note?: string): Promise<LiveResult> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(reportId) || (status !== "resolved" && status !== "dismissed")) return { ok: false, error: "Invalid report update.", code: "invalid" };
  const { error } = await ctx.supabase.rpc("admin_resolve_report", { p_report_id: reportId, p_status: status, p_note: String(note ?? "").trim().slice(0, 1000) || null });
  return error ? dbFailure(error, "Couldn't update the report.") : { ok: true };
}

// ---------------------------------------------------------------------------
// Users, audit log, email delivery status
// ---------------------------------------------------------------------------

export interface AdminUser {
  id: string;
  name: string;
  email: string | null;
  status: "active" | "suspended";
  isAdmin: boolean;
  mode: "donor" | "requester";
  country: string | null;
  createdAt: string;
  requestsCount: number;
  openReportsAgainst: number;
}

export async function adminListUsersAction(search?: string): Promise<LiveResult<{ items: AdminUser[] }>> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase.rpc("admin_list_users", { p_search: String(search ?? "").trim().slice(0, 100) || null, p_limit: 500 });
  if (error) return dbFailure(error, "Couldn't load users.");
  type Row = { id: string; display_name: string; email: string | null; status: AdminUser["status"]; is_admin: boolean; active_mode: AdminUser["mode"]; country_code: string | null; created_at: string; requests_count: number | string; open_reports_against: number | string };
  return {
    ok: true,
    items: ((data ?? []) as Row[]).map((u) => ({
      id: u.id,
      name: u.display_name,
      email: u.email,
      status: u.status,
      isAdmin: u.is_admin,
      mode: u.active_mode,
      country: u.country_code,
      createdAt: u.created_at,
      requestsCount: num(u.requests_count),
      openReportsAgainst: num(u.open_reports_against),
    })),
  };
}

export async function adminSetUserStatusAction(userId: string, status: "active" | "suspended", reason?: string): Promise<LiveResult> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  if (!isUuid(userId) || (status !== "active" && status !== "suspended")) return { ok: false, error: "Invalid update.", code: "invalid" };
  const { error } = await ctx.supabase.rpc("admin_set_user_status", { p_user_id: userId, p_status: status, p_reason: String(reason ?? "").trim().slice(0, 500) || null });
  return error ? dbFailure(error, "Couldn't update this account.") : { ok: true };
}

export interface AuditEntry {
  id: string;
  actorName: string;
  action: string;
  targetTable: string | null;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export async function adminAuditLogAction(limit = 200): Promise<LiveResult<{ items: AuditEntry[] }>> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase
    .from("admin_audit_logs")
    .select("id, actor_id, action, target_table, target_id, details, created_at")
    .order("created_at", { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 500));
  if (error) return dbFailure(error, "Couldn't load the audit log.");
  const actorIds = [...new Set((data ?? []).map((a) => a.actor_id as string | null).filter((x): x is string => !!x))];
  const { data: actors } = actorIds.length ? await ctx.supabase.from("profiles").select("id, display_name").in("id", actorIds) : { data: [] as { id: string; display_name: string }[] };
  const names = new Map((actors ?? []).map((a) => [a.id as string, a.display_name as string]));
  return {
    ok: true,
    items: (data ?? []).map((a) => ({
      id: a.id,
      actorName: a.actor_id ? (names.get(a.actor_id) ?? "Moderator") : "System",
      action: a.action,
      targetTable: a.target_table,
      targetId: a.target_id,
      details: (a.details ?? {}) as Record<string, unknown>,
      createdAt: a.created_at,
    })),
  };
}

export interface EmailDeliveryStats {
  pending: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
  recentFailures: { kind: string; error: string | null; attempts: number; createdAt: string }[];
}

/** Delivery status for the admin dashboard (counts and recent errors; no addresses or content). */
export async function adminEmailStatsAction(): Promise<LiveResult<{ stats: EmailDeliveryStats }>> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx;
  const { data, error } = await ctx.supabase.from("email_outbox").select("status, kind, last_error, attempts, created_at").order("created_at", { ascending: false }).limit(1000);
  if (error) return dbFailure(error, "Couldn't load email status.");
  const rows = data ?? [];
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return {
    ok: true,
    stats: {
      pending: count("pending"),
      sending: count("sending"),
      sent: count("sent"),
      failed: count("failed"),
      skipped: count("skipped"),
      recentFailures: rows
        .filter((r) => r.status === "failed")
        .slice(0, 10)
        .map((r) => ({ kind: r.kind, error: r.last_error, attempts: r.attempts, createdAt: r.created_at })),
    },
  };
}
