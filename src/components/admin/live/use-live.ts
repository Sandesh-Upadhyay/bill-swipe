"use client";

import * as React from "react";
import { toast } from "sonner";
import { useAuthStore } from "@/store/auth-store";
import { DECISION_REASONS, type OwnRequestRow, type RequestDecision } from "@/lib/live/types";
import type { VerificationCheckStatus } from "@/lib/types";

/*
 * Helpers for the admin console in live mode (a real Supabase admin account).
 * The server re-checks is_admin() on every action; nothing here grants or computes permissions.
 */

type LiveFailureLike = { ok: false; error: string; code?: string };
type AnyLiveResult = { ok: true } | LiveFailureLike;
/** The success branch of a Server Action result. */
type Success<R> = Extract<R, { ok: true }>;

/** True for a real (Supabase) account. The admin layout's RouteGuard already required is_admin(). */
export function useIsLiveAdmin() {
  return useAuthStore((s) => s.session?.source === "supabase");
}

export function useLiveUserId() {
  return useAuthStore((s) => (s.session?.source === "supabase" ? s.session.userId : null));
}

const NETWORK_ERROR = "Couldn't reach the server. Check your connection and try again.";

export type LiveQuery<T> =
  | { status: "loading"; data?: undefined; error?: undefined; refreshing: false; reload: () => void }
  | { status: "error"; data?: undefined; error: string; refreshing: false; reload: () => void }
  | { status: "ready"; data: T; error?: undefined; refreshing: boolean; reload: () => void };

type Settled<T> = { key: string; token: string; value: { ok: true; data: T } | { ok: false; error: string } };

/**
 * Loads a Server Action result for `key`. Changing `key` shows the loading state; `reload()` keeps the
 * current data on screen (refreshing: true) until the new result arrives.
 */
export function useLiveQuery<R extends AnyLiveResult>(load: () => Promise<R>, key = "default"): LiveQuery<Success<R>> {
  type T = Success<R>;
  const [nonce, setNonce] = React.useState(0);
  const [settled, setSettled] = React.useState<Settled<T> | null>(null);
  const loadRef = React.useRef(load);
  React.useEffect(() => {
    loadRef.current = load;
  });
  const token = `${key}#${nonce}`;

  React.useEffect(() => {
    let cancelled = false;
    async function run() {
      let value: Settled<T>["value"];
      try {
        const res: AnyLiveResult = await loadRef.current();
        value = res.ok ? { ok: true, data: res as unknown as T } : { ok: false, error: res.error };
      } catch {
        value = { ok: false, error: NETWORK_ERROR };
      }
      if (!cancelled) setSettled({ key, token, value });
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [key, token]);

  const reload = React.useCallback(() => setNonce((n) => n + 1), []);

  if (!settled || settled.key !== key) return { status: "loading", refreshing: false, reload };
  if (!settled.value.ok) {
    // A failed refresh of the same key shows the error (with retry) instead of silently keeping stale data.
    return { status: "error", error: settled.value.error, refreshing: false, reload };
  }
  return { status: "ready", data: settled.value.data, refreshing: settled.token !== token, reload };
}

/** Fired after a live moderation change so the admin sidebar can refresh its queue/report counts. */
export const ADMIN_CHANGED_EVENT = "billswipe:admin-changed";
export function announceAdminChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ADMIN_CHANGED_EVENT));
}

/** Runs a moderation Server Action: toasts the server's error, or the success message, and reports success. */
export async function runLiveAction(fn: () => Promise<AnyLiveResult>, success?: string): Promise<boolean> {
  try {
    const res: AnyLiveResult = await fn();
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    if (success) toast.success(success);
    return true;
  } catch {
    toast.error(NETWORK_ERROR);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const RAW_STATUS_LABEL: Record<OwnRequestRow["status"], string> = {
  draft: "Draft",
  pending_review: "Pending review",
  needs_info: "More info requested",
  active: "Live",
  completed: "Completed",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

export const DECISION_LABEL: Record<RequestDecision["decision"], string> = {
  approve: "Approved (moderator-reviewed)",
  reject: "Rejected",
  request_info: "More information requested",
};

export function decisionReasonLabel(code: string | null | undefined) {
  if (!code || code === "approved") return null;
  return DECISION_REASONS.find((r) => r.value === code)?.label ?? code;
}

export const CHECK_FIELDS = [
  { id: "identity", label: "Identity", help: "The requester appears to be who they say they are." },
  { id: "document", label: "Bill document", help: "The document is readable, genuine-looking and matches the request (amount, due date)." },
  { id: "recipient", label: "Recipient / payee", help: "The bill's payee (provider, school, clinic…) matches the request." },
] as const;
export type CheckField = (typeof CHECK_FIELDS)[number]["id"];

export const CHECK_STATE_LABEL: Record<VerificationCheckStatus, string> = { pending: "Pending", passed: "Passed", failed: "Failed" };
export const CHECK_STATE_TONE: Record<VerificationCheckStatus, string> = {
  pending: "bg-zinc-500/14 text-zinc-700 dark:text-zinc-300",
  passed: "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300",
  failed: "bg-red-500/12 text-red-700 dark:text-red-300",
};

/** Readable names for admin_audit_logs.action values. Unknown actions fall back to a humanised name. */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  decide_request: "Moderation decision",
  record_review: "Review recorded",
  view_document: "Document viewed",
  open_document: "Document viewed",
  duplicate_document_detected: "Duplicate document detected",
  flag_request: "Request flagged",
  unflag_request: "Flag removed",
  set_flag: "Flag changed",
  suspend_user: "Account suspended",
  reactivate_user: "Account reactivated",
  set_user_status: "Account status changed",
  resolve_report: "Report resolved",
  dismiss_report: "Report dismissed",
  set_document_status: "Document status changed",
};

export function auditActionLabel(action: string) {
  if (AUDIT_ACTION_LABELS[action]) return AUDIT_ACTION_LABELS[action];
  const words = action.replace(/[_.-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Admin action";
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileKindLabel(mime: string) {
  if (mime === "application/pdf") return "PDF";
  if (mime.startsWith("image/")) return mime.slice(6).toUpperCase().replace("JPEG", "JPG");
  return "File";
}
