"use client";

import * as React from "react";
import { Flag } from "lucide-react";
import type { CategoryId, CountryCode } from "@/lib/types";
import { adminListRequestsAction, type AdminRequestRow } from "@/lib/live/actions/admin";
import type { OwnRequestRow } from "@/lib/live/types";
import { PageHeader } from "@/components/layout/page-parts";
import { DemoAvatar } from "@/components/brand/demo-avatar";
import { Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/basic";
import { Switch, Label } from "@/components/ui/primitives";
import { CategoryBadge, VerificationBadge } from "@/components/requests/badges";
import { CATEGORIES, COUNTRIES, COUNTRY_MAP } from "@/lib/constants";
import { formatCurrency, formatDate, toUsd } from "@/lib/utils";
import { FilterSelect, ResultCount, SearchInput, SortableHead, TableEmpty, Toolbar, sortBy, useSort } from "@/components/admin/table-tools";
import { RequestDetailDrawer } from "@/components/admin/request-detail-drawer";
import { LiveError, LiveLoading, LiveStatusBadge, RefreshingHint } from "./live-states";
import { RAW_STATUS_LABEL, useLiveQuery } from "./use-live";

type SortKey = "title" | "amount" | "createdAt" | "dueDate" | "documents" | "reports";
type RawStatus = Exclude<OwnRequestRow["status"], "draft">;
const STATUS_FILTERS: RawStatus[] = ["pending_review", "needs_info", "active", "completed", "rejected", "withdrawn"];

/** Live "All requests" table: every real request except drafts. */
export function LiveRequestsTable() {
  const query = useLiveQuery(() => adminListRequestsAction("all"), "all");
  const [q, setQ] = React.useState("");
  const [status, setStatus] = React.useState<"all" | RawStatus>("all");
  const [category, setCategory] = React.useState<"all" | CategoryId>("all");
  const [country, setCountry] = React.useState<"all" | CountryCode>("all");
  const [flaggedOnly, setFlaggedOnly] = React.useState(false);
  const [reportedOnly, setReportedOnly] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const { sort, toggle } = useSort<SortKey>({ key: "createdAt", dir: "desc" });

  const items: AdminRequestRow[] = query.status === "ready" ? query.data.items : [];
  const term = q.trim().toLowerCase();
  const filtered = items.filter(
    ({ request: r, requesterName, rawStatus, openReports }) =>
      (!term || r.title.toLowerCase().includes(term) || requesterName.toLowerCase().includes(term) || r.city.toLowerCase().includes(term) || r.id.includes(term)) &&
      (status === "all" || rawStatus === status) &&
      (category === "all" || r.category === category) &&
      (country === "all" || r.country === country) &&
      (!flaggedOnly || r.flagged) &&
      (!reportedOnly || openReports > 0),
  );
  const rows = sortBy(filtered, sort, (row, k) =>
    k === "amount"
      ? toUsd(row.request.amount, row.request.currency)
      : k === "documents"
        ? row.documentCount
        : k === "reports"
          ? row.openReports
          : row.request[k],
  );

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        eyebrow="Moderation"
        title="All requests"
        description="Every real request except unsubmitted drafts. Select a row to review it, open its documents and take action."
        actions={<RefreshingHint show={query.refreshing} />}
      />
      <Card className="overflow-hidden">
        <Toolbar>
          <SearchInput value={q} onChange={setQ} placeholder="Search title, requester, city or ID" label="Search requests" />
          <FilterSelect
            label="Filter by status"
            value={status}
            onChange={setStatus}
            options={[{ value: "all", label: "All statuses" }, ...STATUS_FILTERS.map((s) => ({ value: s, label: RAW_STATUS_LABEL[s] }))]}
          />
          <FilterSelect
            label="Filter by category"
            value={category}
            onChange={setCategory}
            options={[{ value: "all", label: "All categories" }, ...CATEGORIES.map((c) => ({ value: c.id, label: c.label }))]}
          />
          <FilterSelect
            label="Filter by country"
            value={country}
            onChange={setCountry}
            options={[{ value: "all", label: "All countries" }, ...COUNTRIES.map((c) => ({ value: c.code, label: `${c.flag} ${c.name}` }))]}
          />
          <div className="flex items-center gap-2">
            <Switch id="live-flagged-only" checked={flaggedOnly} onCheckedChange={setFlaggedOnly} />
            <Label htmlFor="live-flagged-only" className="text-sm font-normal">
              Flagged only
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch id="live-reported-only" checked={reportedOnly} onCheckedChange={setReportedOnly} />
            <Label htmlFor="live-reported-only" className="text-sm font-normal">
              Open reports
            </Label>
          </div>
          {query.status === "ready" && <ResultCount shown={rows.length} total={items.length} noun="requests" />}
        </Toolbar>
        {query.status === "loading" ? (
          <LiveLoading className="p-4" rows={5} label="Loading requests" />
        ) : query.status === "error" ? (
          <LiveError className="m-4" error={query.error} onRetry={query.reload} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Request" sortKey="title" sort={sort} onSort={toggle} />
                <TableHead>Category</TableHead>
                <TableHead>Country</TableHead>
                <SortableHead label="Amount" sortKey="amount" sort={sort} onSort={toggle} />
                <SortableHead label="Docs" sortKey="documents" sort={sort} onSort={toggle} />
                <SortableHead label="Reports" sortKey="reports" sort={sort} onSort={toggle} />
                <TableHead>Status</TableHead>
                <TableHead>Review</TableHead>
                <SortableHead label="Created" sortKey="createdAt" sort={sort} onSort={toggle} />
                <SortableHead label="Due" sortKey="dueDate" sort={sort} onSort={toggle} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableEmpty colSpan={10} message={items.length === 0 ? "No real requests have been submitted yet." : undefined} />
              ) : (
                rows.map(({ request: r, rawStatus, requesterName, documentCount, openReports }) => (
                  <TableRow
                    key={r.id}
                    tabIndex={0}
                    className="cursor-pointer"
                    onClick={() => setOpenId(r.id)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpenId(r.id))}
                  >
                    <TableCell className="max-w-72">
                      <span className="flex items-center gap-3">
                        <DemoAvatar seed={r.image} className="size-8" label={requesterName} />
                        <span className="grid min-w-0">
                          <span className="flex items-center gap-1.5 truncate font-medium">
                            {r.flagged && <Flag className="size-3.5 shrink-0 text-destructive" aria-label="Flagged" />}
                            <span className="truncate">{r.title}</span>
                          </span>
                          <span className="text-xs text-muted-foreground">{requesterName}</span>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <CategoryBadge category={r.category} />
                    </TableCell>
                    <TableCell>
                      {COUNTRY_MAP[r.country]?.flag} {r.country}
                    </TableCell>
                    <TableCell className="font-medium tabular-nums">{formatCurrency(r.amount, r.currency)}</TableCell>
                    <TableCell className={documentCount === 0 ? "font-medium text-destructive tabular-nums" : "tabular-nums"}>{documentCount}</TableCell>
                    <TableCell className={openReports > 0 ? "font-medium text-amber-700 tabular-nums dark:text-amber-300" : "tabular-nums text-muted-foreground"}>
                      {openReports}
                    </TableCell>
                    <TableCell>
                      <LiveStatusBadge status={rawStatus} />
                    </TableCell>
                    <TableCell>
                      <VerificationBadge state={r.verification} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(r.createdAt)}</TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(r.dueDate)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        )}
      </Card>
      <RequestDetailDrawer requestId={openId} onOpenChange={(o) => !o && setOpenId(null)} onChanged={query.reload} />
    </div>
  );
}
