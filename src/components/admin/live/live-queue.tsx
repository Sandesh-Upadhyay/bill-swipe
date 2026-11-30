"use client";

import * as React from "react";
import { CalendarClock, ClipboardCheck, FileSearch, FileText, FileX, Flag, Search, SearchX } from "lucide-react";
import { adminListRequestsAction, type AdminRequestRow } from "@/lib/live/actions/admin";
import { PageHeader, EmptyState } from "@/components/layout/page-parts";
import { DemoAvatar } from "@/components/brand/demo-avatar";
import { Button } from "@/components/ui/button";
import { Badge, Card, Input, NativeSelect } from "@/components/ui/basic";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/primitives";
import { CategoryBadge, CountryLabel, VerificationBadge } from "@/components/requests/badges";
import { formatCurrency, timeAgo, dueLabel } from "@/lib/utils";
import { RequestDetailDrawer } from "@/components/admin/request-detail-drawer";
import { LiveError, LiveHonestyNote, LiveLoading, LiveStatusBadge, RefreshingHint } from "./live-states";
import { useLiveQuery } from "./use-live";

type QueueTab = "all" | "pending_review" | "needs_info";
type QueueSort = "oldest" | "reports" | "due" | "documents";

/** Live verification queue: real requests awaiting review (pending review or awaiting more info). */
export function LiveVerificationQueue() {
  const query = useLiveQuery(() => adminListRequestsAction("queue"), "queue");
  const [tab, setTab] = React.useState<QueueTab>("all");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [sort, setSort] = React.useState<QueueSort>("oldest");

  const items: AdminRequestRow[] = query.status === "ready" ? query.data.items : [];
  const counts = {
    all: items.length,
    pending_review: items.filter((r) => r.rawStatus === "pending_review").length,
    needs_info: items.filter((r) => r.rawStatus === "needs_info").length,
  };
  const q = search.trim().toLowerCase();
  const shown = items
    .filter((r) => tab === "all" || r.rawStatus === tab)
    .filter((r) => !q || [r.request.title, r.requesterName, r.request.city, r.request.id].some((f) => f.toLowerCase().includes(q)))
    .sort((a, b) =>
      sort === "reports"
        ? b.openReports - a.openReports || a.request.createdAt.localeCompare(b.request.createdAt)
        : sort === "due"
          ? a.request.dueDate.localeCompare(b.request.dueDate)
          : sort === "documents"
            ? a.documentCount - b.documentCount || a.request.createdAt.localeCompare(b.request.createdAt)
            : a.request.createdAt.localeCompare(b.request.createdAt),
    );

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow="Moderation"
        title="Verification queue"
        description="Real requests waiting for a moderator: new submissions, edits sent back for review, and requests awaiting more information from the requester."
        actions={<RefreshingHint show={query.refreshing} />}
      />
      <LiveHonestyNote className="mb-6" />

      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs value={tab} onValueChange={(v) => setTab(v as QueueTab)}>
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="all">All ({counts.all})</TabsTrigger>
            <TabsTrigger value="pending_review">Pending review ({counts.pending_review})</TabsTrigger>
            <TabsTrigger value="needs_info">Awaiting info ({counts.needs_info})</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] lg:w-[28rem]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, requester, city or ID"
              aria-label="Search the verification queue"
              className="pl-9"
            />
          </div>
          <NativeSelect aria-label="Sort the queue" value={sort} onChange={(e) => setSort(e.target.value as QueueSort)} className="sm:w-44">
            <option value="oldest">Oldest first</option>
            <option value="reports">Most reports first</option>
            <option value="documents">Fewest documents first</option>
            <option value="due">Due soonest</option>
          </NativeSelect>
        </div>
      </div>

      {query.status === "loading" ? (
        <LiveLoading rows={3} label="Loading the verification queue" />
      ) : query.status === "error" ? (
        <LiveError error={query.error} onRetry={query.reload} />
      ) : shown.length === 0 ? (
        q ? (
          <EmptyState
            icon={SearchX}
            title="No matching requests"
            description={`Nothing in this view matches “${search.trim()}”.`}
            action={
              <Button variant="outline" onClick={() => setSearch("")}>
                Clear search
              </Button>
            }
          />
        ) : (
          <EmptyState icon={ClipboardCheck} title="Nothing to review" description="No real requests are waiting for a moderator right now." />
        )
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-4">
          {shown.map((row) => {
            const r = row.request;
            return (
              <li key={r.id}>
                <Card className="grid gap-4 p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                    <DemoAvatar seed={r.image} className="size-12" rounded="2xl" label={row.requesterName} />
                    <div className="grid min-w-0 flex-1 gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-semibold wrap-anywhere">{r.title}</h2>
                        <LiveStatusBadge status={row.rawStatus} />
                        <VerificationBadge state={r.verification} />
                        {r.flagged && (
                          <Badge className="bg-red-500/12 text-red-700 dark:text-red-300">
                            <Flag /> Flagged
                          </Badge>
                        )}
                      </div>
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>{row.requesterName}</span>
                        <CountryLabel country={r.country} city={r.city} />
                        <span>Submitted {timeAgo(r.createdAt)}</span>
                        <span className="inline-flex items-center gap-1">
                          <CalendarClock className="size-3.5" aria-hidden /> {dueLabel(r.dueDate)}
                        </span>
                      </p>
                      <p className="line-clamp-2 text-sm text-muted-foreground">{r.summary}</p>
                    </div>
                    <div className="grid gap-1 sm:text-right">
                      <span className="text-lg font-semibold tabular-nums">{formatCurrency(r.amount, r.currency)}</span>
                      <CategoryBadge category={r.category} className="sm:justify-self-end" />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-muted/40 p-3 text-xs">
                    <Badge
                      className={
                        row.documentCount === 0 ? "bg-red-500/12 text-red-700 dark:text-red-300" : "bg-muted text-foreground"
                      }
                    >
                      {row.documentCount === 0 ? <FileX aria-hidden /> : <FileText aria-hidden />}
                      {row.documentCount === 0 ? "No document" : `${row.documentCount} document${row.documentCount === 1 ? "" : "s"}`}
                    </Badge>
                    <Badge
                      className={
                        row.openReports > 0
                          ? "bg-amber-500/14 text-amber-800 dark:text-amber-300"
                          : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                      }
                    >
                      <Flag aria-hidden />
                      {row.openReports > 0 ? `${row.openReports} open report${row.openReports === 1 ? "" : "s"}` : "No open reports"}
                    </Badge>
                  </div>
                  {r.adminNote && (
                    <p className="rounded-xl bg-sky-500/10 px-3 py-2 text-xs text-sky-900 dark:text-sky-200">
                      <strong>Message sent to requester:</strong> {r.adminNote}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
                    <Button size="sm" onClick={() => setOpenId(r.id)}>
                      <FileSearch /> Review request &amp; documents
                    </Button>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      <RequestDetailDrawer requestId={openId} onOpenChange={(o) => !o && setOpenId(null)} onChanged={query.reload} />
    </div>
  );
}
