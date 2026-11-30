"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, ClipboardCheck, Flag, ListChecks, Mail, XCircle } from "lucide-react";
import { adminEmailStatsAction, adminListReportsAction, adminListRequestsAction, type EmailDeliveryStats } from "@/lib/live/actions/admin";
import { PageHeader, StatCard, EmptyState } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import { DemoAvatar } from "@/components/brand/demo-avatar";
import { VerificationBadge } from "@/components/requests/badges";
import { formatCurrency, formatNumber, timeAgo } from "@/lib/utils";
import { formatAuditTime } from "@/lib/admin/audit";
import { ChartCard } from "@/components/admin/charts";
import { RequestDetailDrawer } from "@/components/admin/request-detail-drawer";
import { LiveError, LiveHonestyNote, LiveLoading, LiveStatusBadge } from "./live-states";
import { useLiveQuery, type LiveQuery } from "./use-live";

const EMAIL_KIND_LABEL: Record<string, string> = {
  request_approved: "Request approved",
  request_rejected: "Request not approved",
  request_needs_info: "More information needed",
};
const emailKindLabel = (k: string) => EMAIL_KIND_LABEL[k] ?? k.replace(/_/g, " ");

/** Live admin overview: real counts from the moderation lists, plus email delivery status. */
export function LiveAdminOverview() {
  const queue = useLiveQuery(() => adminListRequestsAction("queue"), "queue");
  const all = useLiveQuery(() => adminListRequestsAction("all"), "all");
  const reports = useLiveQuery(() => adminListReportsAction(), "reports");
  const email = useLiveQuery(() => adminEmailStatsAction(), "email");
  const [openId, setOpenId] = React.useState<string | null>(null);

  const queueItems = queue.status === "ready" ? queue.data.items : [];
  const allItems = all.status === "ready" ? all.data.items : [];
  const reportItems = reports.status === "ready" ? reports.data.items : [];
  const value = (ready: boolean, n: number) => (ready ? formatNumber(n) : "—");
  const allReady = all.status === "ready";
  const openReports = reportItems.filter((r) => r.status === "open").length;
  const recent = [...allItems].sort((a, b) => b.request.createdAt.localeCompare(a.request.createdAt)).slice(0, 6);
  const reloadAll = () => {
    queue.reload();
    all.reload();
    reports.reload();
  };

  return (
    <div className="mx-auto grid max-w-7xl gap-6">
      <PageHeader
        eyebrow="Overview"
        title="Moderation at a glance"
        description="Live figures from the database for real accounts and requests."
        className="mb-0"
        actions={
          <Button asChild>
            <Link href="/admin/verification">
              <ClipboardCheck /> Review queue{queue.status === "ready" ? ` (${queueItems.length})` : ""}
            </Link>
          </Button>
        }
      />
      <LiveHonestyNote />

      {(queue.status === "error" || all.status === "error" || reports.status === "error") && (
        <LiveError error={queue.error ?? all.error ?? reports.error ?? "Couldn't load the figures."} onRetry={reloadAll} className="py-8" />
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Awaiting review"
          value={value(queue.status === "ready", queueItems.length)}
          hint={queue.status === "ready" ? `${queueItems.filter((r) => r.rawStatus === "needs_info").length} awaiting info from the requester` : undefined}
          icon={ClipboardCheck}
          tone="warning"
        />
        <StatCard label="Open reports" value={value(reports.status === "ready", openReports)} hint={reports.status === "ready" ? `${reportItems.length} reports all-time` : undefined} icon={Flag} tone="warning" />
        <StatCard
          label="Live requests"
          value={value(allReady, allItems.filter((r) => r.rawStatus === "active").length)}
          hint="Moderator-reviewed and visible to donors"
          icon={ListChecks}
          tone="primary"
        />
        <StatCard label="Rejected" value={value(allReady, allItems.filter((r) => r.rawStatus === "rejected").length)} icon={XCircle} tone="muted" />
        <StatCard
          label="Submitted requests"
          value={value(allReady, allItems.length)}
          hint={allReady ? `${allItems.filter((r) => r.request.flagged).length} flagged · drafts excluded` : undefined}
          icon={ListChecks}
        />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <ChartCard
          title="Verification queue"
          description="Oldest first"
          action={
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/verification">
                View all <ArrowRight />
              </Link>
            </Button>
          }
        >
          {queue.status === "loading" ? (
            <LiveLoading rows={3} label="Loading the queue" />
          ) : queue.status === "error" ? (
            <p className="text-sm text-muted-foreground">Couldn&apos;t load the queue.</p>
          ) : queueItems.length === 0 ? (
            <EmptyState icon={ClipboardCheck} title="Queue is clear" description="No real requests are waiting for review." className="py-8" />
          ) : (
            <ul className="grid gap-2">
              {queueItems.slice(0, 5).map(({ request: r, rawStatus, requesterName, documentCount }) => (
                <li key={r.id}>
                  <button onClick={() => setOpenId(r.id)} className="flex w-full items-center gap-3 rounded-xl border p-3 text-left transition hover:bg-muted/60">
                    <DemoAvatar seed={r.image} className="size-9" label={requesterName} />
                    <span className="grid min-w-0 flex-1">
                      <span className="truncate text-sm font-medium">{r.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {requesterName} · {timeAgo(r.createdAt)} · {documentCount} doc{documentCount === 1 ? "" : "s"}
                      </span>
                    </span>
                    <LiveStatusBadge status={rawStatus} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </ChartCard>

        <EmailDeliveryCard query={email} />
      </div>

      <ChartCard
        title="Recent requests"
        description="Newest submissions"
        action={
          <Button asChild variant="ghost" size="sm">
            <Link href="/admin/requests">
              All requests <ArrowRight />
            </Link>
          </Button>
        }
      >
        {all.status === "loading" ? (
          <LiveLoading rows={4} label="Loading recent requests" />
        ) : all.status === "error" ? (
          <p className="text-sm text-muted-foreground">Couldn&apos;t load recent requests.</p>
        ) : recent.length === 0 ? (
          <EmptyState icon={ListChecks} title="No requests yet" description="Submitted requests from real accounts will appear here." className="py-8" />
        ) : (
          <ul className="divide-y">
            {recent.map(({ request: r, rawStatus, requesterName }) => (
              <li key={r.id}>
                <button
                  onClick={() => setOpenId(r.id)}
                  className="flex w-full flex-col gap-2 py-3 text-left transition hover:bg-muted/40 sm:flex-row sm:items-center sm:gap-4 sm:px-2"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-3">
                    <DemoAvatar seed={r.image} className="size-9" label={requesterName} />
                    <span className="grid min-w-0">
                      <span className="truncate text-sm font-medium">{r.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {requesterName} · {r.city} · {timeAgo(r.createdAt)}
                      </span>
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium tabular-nums">{formatCurrency(r.amount, r.currency)}</span>
                    <LiveStatusBadge status={rawStatus} />
                    <VerificationBadge state={r.verification} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </ChartCard>

      <RequestDetailDrawer requestId={openId} onOpenChange={(o) => !o && setOpenId(null)} onChanged={reloadAll} />
    </div>
  );
}

function EmailDeliveryCard({ query }: { query: LiveQuery<{ stats: EmailDeliveryStats }> }) {
  return (
    <ChartCard title="Email delivery" description="Notification emails queued by moderation decisions">
      {query.status === "loading" ? (
        <LiveLoading rows={2} label="Loading email status" />
      ) : query.status === "error" ? (
        <LiveError error={query.error} onRetry={query.reload} className="py-6" />
      ) : (
        <EmailStats stats={query.data.stats} />
      )}
    </ChartCard>
  );
}

function EmailStats({ stats }: { stats: EmailDeliveryStats }) {
  const total = stats.pending + stats.sending + stats.sent + stats.failed + stats.skipped;
  const stuck = stats.pending > 0 && stats.sent + stats.failed + stats.skipped + stats.sending === 0;
  const cells: { label: string; value: number; tone: string }[] = [
    { label: "Pending", value: stats.pending + stats.sending, tone: "text-amber-700 dark:text-amber-300" },
    { label: "Sent", value: stats.sent, tone: "text-emerald-700 dark:text-emerald-300" },
    { label: "Failed", value: stats.failed, tone: "text-red-700 dark:text-red-300" },
    { label: "Skipped", value: stats.skipped, tone: "text-muted-foreground" },
  ];
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-4 gap-2">
        {cells.map((c) => (
          <div key={c.label} className="rounded-xl border p-2.5 text-center">
            <dt className="text-[11px] text-muted-foreground">{c.label}</dt>
            <dd className={`text-lg font-semibold tabular-nums ${c.tone}`}>{formatNumber(c.value)}</dd>
          </div>
        ))}
      </dl>
      {total === 0 && <p className="text-sm text-muted-foreground">No emails queued yet. Decisions on requests queue a notification email to the requester.</p>}
      {stuck && (
        <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
          <Mail className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            Every email is still pending. Sending needs <code>SUPABASE_SECRET_KEY</code>, <code>RESEND_API_KEY</code> and <code>EMAIL_FROM</code> to be
            configured on the server. In-app notifications work without them.
          </span>
        </p>
      )}
      {stats.skipped > 0 && <p className="text-xs text-muted-foreground">Skipped emails are usually for people who turned email notifications off.</p>}
      {stats.recentFailures.length > 0 && (
        <div className="grid gap-2">
          <p className="flex items-center gap-1.5 text-xs font-semibold">
            <AlertTriangle className="size-3.5 text-red-600" aria-hidden /> Recent failures
          </p>
          <ul className="grid gap-1.5">
            {stats.recentFailures.map((f, i) => (
              <li key={`${f.createdAt}-${i}`} className="rounded-xl border px-3 py-2 text-xs">
                <span className="font-medium">{emailKindLabel(f.kind)}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {f.attempts} attempt{f.attempts === 1 ? "" : "s"} · {formatAuditTime(f.createdAt)}
                </span>
                {f.error && <p className="mt-0.5 text-muted-foreground wrap-anywhere">{f.error}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
