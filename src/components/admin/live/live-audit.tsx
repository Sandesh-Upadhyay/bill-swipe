"use client";

import * as React from "react";
import Link from "next/link";
import {
  BadgeCheck,
  Ban,
  ClipboardList,
  Copy,
  Eye,
  Flag,
  History,
  MessageSquareMore,
  SearchX,
  UserCog,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { adminAuditLogAction, type AuditEntry } from "@/lib/live/actions/admin";
import { PageHeader, EmptyState } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/basic";
import { FilterSelect, ResultCount, SearchInput, Toolbar } from "@/components/admin/table-tools";
import { RequestDetailDrawer } from "@/components/admin/request-detail-drawer";
import { formatAuditTime } from "@/lib/admin/audit";
import { cn } from "@/lib/utils";
import { LiveError, LiveLoading, RefreshingHint } from "./live-states";
import { DECISION_LABEL, auditActionLabel, decisionReasonLabel, useLiveQuery } from "./use-live";

const PAGE_SIZE = 50;
const LIMIT = 500;

const TONES = {
  green: "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300",
  red: "bg-red-500/12 text-red-700 dark:text-red-300",
  amber: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
  sky: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  violet: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  muted: "bg-muted text-muted-foreground",
};

function str(v: unknown) {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Icon, tone and a one-line description of an audit entry, built from its action and details. */
function describe(e: AuditEntry): { icon: LucideIcon; tone: string; text: string } {
  const d = e.details ?? {};
  switch (e.action) {
    case "decide_request": {
      const decision = str(d.decision) as keyof typeof DECISION_LABEL | null;
      const reason = decisionReasonLabel(str(d.reason));
      const label = decision ? (DECISION_LABEL[decision] ?? decision) : "Decision recorded";
      return {
        icon: decision === "approve" ? BadgeCheck : decision === "reject" ? XCircle : MessageSquareMore,
        tone: decision === "approve" ? TONES.green : decision === "reject" ? TONES.red : TONES.sky,
        text: reason ? `${label} · ${reason}` : label,
      };
    }
    case "record_review": {
      const checks = ["identity", "document", "recipient"]
        .map((k) => {
          const v = str(d[k]) ?? str(d[`${k}_check`]);
          return v ? `${k} ${v}` : null;
        })
        .filter(Boolean);
      return { icon: ClipboardList, tone: TONES.violet, text: checks.length ? `Review recorded: ${checks.join(", ")}` : "Review recorded" };
    }
    case "view_document":
    case "open_document":
      return { icon: Eye, tone: TONES.muted, text: "Opened a private bill document (60-second link)" };
    case "duplicate_document_detected":
      return { icon: Copy, tone: TONES.red, text: "The same file was uploaded on another request" };
    case "flag_request":
    case "unflag_request":
    case "set_flag": {
      const flagged = e.action === "flag_request" || (e.action === "set_flag" && d.flagged === true);
      const reason = str(d.reason);
      return { icon: Flag, tone: TONES.amber, text: `${flagged ? "Flagged request" : "Removed flag"}${reason ? ` · ${reason}` : ""}` };
    }
    case "suspend_user":
      return { icon: Ban, tone: TONES.red, text: `Suspended an account${str(d.reason) ? ` · ${str(d.reason)}` : ""}` };
    case "reactivate_user":
      return { icon: UserCog, tone: TONES.green, text: `Reactivated an account${str(d.reason) ? ` · ${str(d.reason)}` : ""}` };
    case "resolve_report":
    case "dismiss_report": {
      const dismissed = e.action === "dismiss_report";
      return {
        icon: Flag,
        tone: dismissed ? TONES.muted : TONES.green,
        text: `${dismissed ? "Dismissed" : "Resolved"} a report${str(d.note) ? ` · ${str(d.note)}` : ""}`,
      };
    }
    case "set_document_status":
      return { icon: ClipboardList, tone: TONES.muted, text: `Document marked ${(str(d.status) ?? "updated").replace(/_/g, " ")}` };
    default:
      return { icon: History, tone: TONES.muted, text: auditActionLabel(e.action) };
  }
}

/** The request an entry is about, if any (directly, or via details.request_id). */
function requestIdOf(e: AuditEntry) {
  if (e.targetTable === "bill_requests" && e.targetId) return e.targetId;
  return str(e.details?.request_id);
}

/** Live, read-only view of the database's append-only admin audit log. */
export function LiveAuditPage() {
  const query = useLiveQuery(() => adminAuditLogAction(LIMIT), "audit");
  const [search, setSearch] = React.useState("");
  const [action, setAction] = React.useState("all");
  const [limit, setLimit] = React.useState(PAGE_SIZE);
  const [openId, setOpenId] = React.useState<string | null>(null);

  const log: AuditEntry[] = query.status === "ready" ? query.data.items : [];
  const actions = [...new Set(log.map((e) => e.action))].sort();
  const options = [{ value: "all", label: "All actions" }, ...actions.map((a) => ({ value: a, label: auditActionLabel(a) }))];
  const q = search.trim().toLowerCase();
  const filtered = log.filter(
    (e) =>
      (action === "all" || e.action === action) &&
      (!q ||
        [describe(e).text, auditActionLabel(e.action), e.actorName, e.targetId ?? "", e.action].some((f) => f.toLowerCase().includes(q))),
  );
  const visible = filtered.slice(0, limit);
  const updateSearch = (v: string) => {
    setSearch(v);
    setLimit(PAGE_SIZE);
  };
  const updateAction = (v: string) => {
    setAction(v);
    setLimit(PAGE_SIZE);
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow="Moderation"
        title="Audit log"
        description="Every moderator action on real data — decisions, reviews, document views, flags, report decisions and account changes — plus automatic duplicate-document detections. Entries are append-only and can't be edited or deleted."
        actions={<RefreshingHint show={query.refreshing} />}
      />

      <Card className="overflow-hidden">
        <Toolbar>
          <SearchInput value={search} onChange={updateSearch} placeholder="Search action, moderator or ID" label="Search the audit log" />
          <FilterSelect value={action} onChange={updateAction} options={options} label="Filter by action type" />
          {query.status === "ready" && <ResultCount shown={filtered.length} total={log.length} noun="entries" />}
        </Toolbar>

        {query.status === "loading" ? (
          <LiveLoading className="p-4" rows={6} label="Loading the audit log" />
        ) : query.status === "error" ? (
          <LiveError className="m-4" error={query.error} onRetry={query.reload} />
        ) : filtered.length === 0 ? (
          <div className="p-4 sm:p-6">
            {log.length === 0 ? (
              <EmptyState
                icon={History}
                title="No moderator actions yet"
                description="Reviews, decisions, document views and account changes will appear here."
                action={
                  <Button asChild>
                    <Link href="/admin/verification">Open the verification queue</Link>
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={SearchX}
                title="No matching entries"
                description="Try a different search or action type."
                action={
                  <Button
                    variant="outline"
                    onClick={() => {
                      updateSearch("");
                      updateAction("all");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            )}
          </div>
        ) : (
          <ol className="divide-y" aria-label="Audit log entries, newest first">
            {visible.map((e) => {
              const meta = describe(e);
              const requestId = requestIdOf(e);
              return (
                <li key={e.id} className="flex items-start gap-3 px-4 py-3.5 sm:px-6">
                  <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", meta.tone)} aria-hidden>
                    <meta.icon className="size-4" />
                  </span>
                  <div className="grid min-w-0 flex-1 gap-1">
                    <p className="text-sm leading-snug wrap-anywhere">{meta.text}</p>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <time dateTime={e.createdAt} className="font-medium text-foreground/80 tabular-nums">
                        {formatAuditTime(e.createdAt)}
                      </time>
                      <span aria-hidden>·</span>
                      <span>{auditActionLabel(e.action)}</span>
                      <span aria-hidden>·</span>
                      <span>{e.actorName}</span>
                      {requestId ? (
                        <>
                          <span aria-hidden>·</span>
                          <button
                            type="button"
                            onClick={() => setOpenId(requestId)}
                            className="rounded text-left font-medium text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                          >
                            Open request
                          </button>
                        </>
                      ) : e.targetTable === "profiles" ? (
                        <>
                          <span aria-hidden>·</span>
                          <Link href="/admin/users" className="font-medium text-primary underline-offset-2 hover:underline">
                            View users
                          </Link>
                        </>
                      ) : e.targetTable === "reports" ? (
                        <>
                          <span aria-hidden>·</span>
                          <Link href="/admin/reports" className="font-medium text-primary underline-offset-2 hover:underline">
                            View reports
                          </Link>
                        </>
                      ) : null}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {filtered.length > visible.length && (
          <div className="border-t p-4 text-center">
            <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE_SIZE)}>
              Show {Math.min(PAGE_SIZE, filtered.length - visible.length)} more
            </Button>
          </div>
        )}
      </Card>

      <p className="mt-4 text-xs text-muted-foreground">
        Showing the newest {LIMIT} entries from the database. The log is written by the database itself; moderators can read it but not change it.
      </p>

      <RequestDetailDrawer requestId={openId} onOpenChange={(o) => !o && setOpenId(null)} onChanged={query.reload} />
    </div>
  );
}
