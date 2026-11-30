"use client";

import * as React from "react";
import { BarChart3, ClipboardCheck, HandCoins, ListChecks, Settings, Tags, XCircle } from "lucide-react";
import { adminListRequestsAction } from "@/lib/live/actions/admin";
import { PageHeader, StatCard, EmptyState } from "@/components/layout/page-parts";
import { CATEGORIES, COUNTRIES, STATUS_META } from "@/lib/constants";
import { formatNumber } from "@/lib/utils";
import { ChartCard } from "@/components/admin/charts";
import { LiveError, LiveLoading, NotConnectedPage, RefreshingHint } from "./live-states";
import { RAW_STATUS_LABEL, useLiveQuery } from "./use-live";

/*
 * Live-mode versions of pages that were built for the fictional demo data. A real admin never sees demo
 * figures presented as real: either real numbers derived from the moderation lists, or a clear notice.
 */

export function LivePledgesNotice() {
  return (
    <NotConnectedPage
      eyebrow="Pledges"
      title="Pledges"
      icon={HandCoins}
      description={
        <>
          <p>
            Real requests receive <strong>pledges</strong>, not donations: a donor says they intend to pay, and BillSwipe processes no payments.
            There is no moderator view of pledges yet, so nothing is shown here rather than demo figures.
          </p>
          <p className="mt-2">Pledge counts appear to requesters on their own dashboard, with donors kept anonymous.</p>
        </>
      }
    />
  );
}

export function LiveCategoriesNotice() {
  return (
    <NotConnectedPage
      eyebrow="Configuration"
      title="Categories"
      icon={Tags}
      description={
        <p>
          Category settings on this page are stored only in this browser for the demo and don&apos;t apply to real requests. Real requests use the
          built-in category list; managing it from here isn&apos;t connected yet.
        </p>
      }
    />
  );
}

export function LiveSettingsNotice() {
  return (
    <NotConnectedPage
      eyebrow="Configuration"
      title="Settings"
      icon={Settings}
      description={
        <p>
          These settings belong to the browser-only demo and have no effect on real accounts or requests. Platform settings for live data
          aren&apos;t connected yet; rules such as &ldquo;a document is required&rdquo; and &ldquo;approve needs all checks passed&rdquo; are enforced by the
          database.
        </p>
      }
    />
  );
}

function BarList({ rows, total }: { rows: { label: string; value: number }[]; total: number }) {
  const shown = rows.filter((r) => r.value > 0);
  if (shown.length === 0) return <p className="text-sm text-muted-foreground">Nothing to show yet.</p>;
  return (
    <ul className="grid gap-2.5">
      {shown.map((r) => {
        const pct = total > 0 ? Math.round((r.value / total) * 100) : 0;
        return (
          <li key={r.label} className="grid gap-1">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate">{r.label}</span>
              <span className="tabular-nums text-muted-foreground">
                {formatNumber(r.value)} · {pct}%
              </span>
            </div>
            <span className="h-1.5 overflow-hidden rounded-full bg-primary/15" aria-hidden>
              <span className="block h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Live analytics: real request counts by status, category and country (no money figures: nothing is paid). */
export function LiveAnalytics() {
  const query = useLiveQuery(() => adminListRequestsAction("all"), "all");
  const items = query.status === "ready" ? query.data.items : [];
  const total = items.length;
  const count = (fn: (row: (typeof items)[number]) => boolean) => items.filter(fn).length;
  const statuses = (Object.keys(STATUS_META) as (keyof typeof STATUS_META)[]).map((s) => ({ label: RAW_STATUS_LABEL[s], value: count((r) => r.rawStatus === s) }));
  const categories = CATEGORIES.map((c) => ({ label: c.label, value: count((r) => r.request.category === c.id) })).sort((a, b) => b.value - a.value);
  const countries = COUNTRIES.map((c) => ({ label: `${c.flag} ${c.name}`, value: count((r) => r.request.country === c.code) })).sort((a, b) => b.value - a.value);
  const decided = count((r) => r.rawStatus === "active" || r.rawStatus === "completed" || r.rawStatus === "rejected");
  const approved = count((r) => r.rawStatus === "active" || r.rawStatus === "completed");

  return (
    <div className="mx-auto grid max-w-7xl gap-6">
      <PageHeader
        eyebrow="Insights"
        title="Analytics"
        description="Live counts of submitted real requests (drafts excluded, newest 300). Pledge and payment charts aren't shown: BillSwipe processes no payments, and pledge analytics aren't connected yet."
        className="mb-0"
        actions={<RefreshingHint show={query.refreshing} />}
      />
      {query.status === "loading" ? (
        <LiveLoading rows={4} label="Loading analytics" />
      ) : query.status === "error" ? (
        <LiveError error={query.error} onRetry={query.reload} />
      ) : total === 0 ? (
        <EmptyState icon={BarChart3} title="No requests yet" description="Analytics appear once real accounts submit requests." />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Submitted requests" value={formatNumber(total)} icon={ListChecks} />
            <StatCard label="Awaiting review" value={formatNumber(count((r) => r.rawStatus === "pending_review" || r.rawStatus === "needs_info"))} icon={ClipboardCheck} tone="warning" />
            <StatCard
              label="Approval rate"
              value={decided > 0 ? `${Math.round((approved / decided) * 100)}%` : "—"}
              hint={`${approved} approved of ${decided} decided`}
              icon={BarChart3}
              tone="primary"
            />
            <StatCard label="Rejected" value={formatNumber(count((r) => r.rawStatus === "rejected"))} icon={XCircle} tone="muted" />
          </div>
          <div className="grid gap-6 lg:grid-cols-3">
            <ChartCard title="By status">
              <BarList rows={statuses} total={total} />
            </ChartCard>
            <ChartCard title="By category">
              <BarList rows={categories} total={total} />
            </ChartCard>
            <ChartCard title="By country">
              <BarList rows={countries} total={total} />
            </ChartCard>
          </div>
        </>
      )}
    </div>
  );
}
