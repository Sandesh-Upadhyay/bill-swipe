import type {
  BillLineItem,
  BillRequest,
  CategoryId,
  CountryCode,
  CurrencyCode,
  RequestStatus,
  SwipeDirection,
  VerificationState,
} from "@/lib/types";
import { avatarPublicUrl } from "@/lib/auth/profile";

/*
 * Types and mappers for real (Supabase) data. Safe to import from client and server code.
 * Public cards never contain documents, moderation notes, emails or requester ids.
 */

/** Row shape returned by discover_feed() / get_public_request(). */
export interface PublicCardRow {
  id: string;
  title: string;
  summary: string;
  story: string;
  category: CategoryId;
  amount: number | string;
  currency: CurrencyCode;
  country_code: CountryCode;
  city: string;
  due_date: string;
  breakdown: { label: string; amount: string | number }[] | null;
  requester_name: string;
  requester_avatar_path: string | null;
  interested_count: number | string;
  pledged_total: number | string;
  pledgers_count: number | string;
  published_at: string | null;
  created_at: string;
  my_swipe: SwipeDirection | null;
  is_saved: boolean;
}

/** bill_requests row as the owner (or an admin) reads it. */
export interface OwnRequestRow {
  id: string;
  requester_id: string;
  title: string;
  summary: string;
  story: string;
  category: CategoryId;
  amount: number | string;
  currency: CurrencyCode;
  country_code: CountryCode;
  city: string;
  due_date: string;
  breakdown: { label: string; amount: string | number }[] | null;
  status: RequestStatus | "draft";
  verification_status: "unverified" | "pending" | "verified" | "rejected";
  is_flagged: boolean;
  moderator_message: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export const OWN_REQUEST_COLUMNS =
  "id, requester_id, title, summary, story, category, amount, currency, country_code, city, due_date, breakdown, status, verification_status, is_flagged, moderator_message, published_at, created_at, updated_at";

export type PledgeStage = "committed" | "payment_pending" | "paid" | "cancelled";

export interface Pledge {
  id: string;
  requestId: string;
  amount: number;
  currency: CurrencyCode;
  stage: PledgeStage;
  message: string | null;
  createdAt: string;
  /** True when the signed-in user made this pledge. */
  mine: boolean;
}

export interface RequestDecision {
  id: string;
  requestId: string;
  decision: "approve" | "reject" | "request_info";
  reasonCode: DecisionReason | "approved";
  message: string | null;
  createdAt: string;
}

export const DECISION_REASONS = [
  { value: "document_unclear", label: "Document is unclear or unreadable" },
  { value: "document_mismatch", label: "Document doesn't match the request" },
  { value: "amount_mismatch", label: "Amount doesn't match the bill" },
  { value: "identity_unverified", label: "Couldn't confirm the requester" },
  { value: "duplicate", label: "Duplicate of another request" },
  { value: "policy_violation", label: "Against BillSwipe's guidelines" },
  { value: "missing_information", label: "Missing information" },
  { value: "other", label: "Other" },
] as const;
export type DecisionReason = (typeof DECISION_REASONS)[number]["value"];

export interface DocumentMeta {
  id: string;
  requestId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: "uploaded" | "under_review" | "accepted" | "rejected";
  createdAt: string;
}

/** Labels that never claim a payment happened. */
export const PLEDGE_STAGE_LABELS: Record<PledgeStage, string> = {
  committed: "Pledged",
  payment_pending: "Payment pending",
  paid: "Paid",
  cancelled: "Cancelled",
};

export const num = (v: number | string | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

function toBreakdown(rows: PublicCardRow["breakdown"]): BillLineItem[] | undefined {
  if (!rows || rows.length === 0) return undefined;
  return rows.map((r) => ({ label: r.label, amount: Number(r.amount) }));
}

/** A discoverable request as donors see it. `amountRaised` holds the PLEDGED total (no money moved). */
export function publicCardToRequest(row: PublicCardRow): BillRequest {
  return {
    id: row.id,
    userId: "",
    name: row.requester_name,
    country: row.country_code,
    city: row.city,
    currency: row.currency,
    category: row.category,
    title: row.title,
    amount: num(row.amount),
    amountRaised: num(row.pledged_total),
    summary: row.summary,
    story: row.story,
    dueDate: row.due_date,
    status: "active",
    verification: "reviewed",
    image: row.id,
    createdAt: row.created_at,
    updatedAt: row.published_at ?? row.created_at,
    supporters: num(row.pledgers_count),
    flagged: false,
    breakdown: toBreakdown(row.breakdown),
    isDemo: false,
    live: {
      pledgedTotal: num(row.pledged_total),
      pledgersCount: num(row.pledgers_count),
      interestedCount: num(row.interested_count),
      mySwipe: row.my_swipe,
      saved: row.is_saved,
      avatarUrl: avatarPublicUrl(row.requester_avatar_path),
      publishedAt: row.published_at,
    },
  };
}

function verificationFor(row: OwnRequestRow): VerificationState {
  if (row.verification_status === "verified") return "reviewed";
  if (row.verification_status === "rejected") return "rejected";
  if (row.verification_status === "pending") return "pending";
  return "unverified";
}

/** The owner's (or an admin's) view of a request. Drafts are shown as pending review. */
export function ownRowToRequest(
  row: OwnRequestRow,
  extra: { name: string; stats?: { interested: number; pledged: number; pledgers: number } },
): BillRequest {
  return {
    id: row.id,
    userId: row.requester_id,
    name: extra.name,
    country: row.country_code,
    city: row.city,
    currency: row.currency,
    category: row.category,
    title: row.title,
    amount: num(row.amount),
    amountRaised: extra.stats?.pledged ?? 0,
    summary: row.summary,
    story: row.story,
    dueDate: row.due_date,
    status: row.status === "draft" ? "pending_review" : row.status,
    verification: verificationFor(row),
    image: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    supporters: extra.stats?.pledgers ?? 0,
    flagged: row.is_flagged,
    breakdown: toBreakdown(row.breakdown),
    adminNote: row.moderator_message ?? undefined,
    isDemo: false,
    live: {
      pledgedTotal: extra.stats?.pledged ?? 0,
      pledgersCount: extra.stats?.pledgers ?? 0,
      interestedCount: extra.stats?.interested ?? 0,
      publishedAt: row.published_at,
    },
  };
}
