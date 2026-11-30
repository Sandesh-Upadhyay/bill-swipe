"use client";

import * as React from "react";
import { CheckCircle2, Eye, Flag, Loader2, XCircle } from "lucide-react";
import { adminListReportsAction, adminResolveReportAction, type AdminReport } from "@/lib/live/actions/admin";
import { PageHeader, StatCard } from "@/components/layout/page-parts";
import { Badge, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea } from "@/components/ui/basic";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/overlays";
import { Label, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/primitives";
import { REPORT_REASONS } from "@/lib/constants";
import { timeAgo } from "@/lib/utils";
import { FilterSelect, ResultCount, SearchInput, TableEmpty, Toolbar } from "@/components/admin/table-tools";
import { RequestDetailDrawer } from "@/components/admin/request-detail-drawer";
import { LiveError, LiveLoading, RefreshingHint } from "./live-states";
import { announceAdminChange, runLiveAction, useLiveQuery } from "./use-live";

type Pending = { kind: "resolved" | "dismissed"; report: AdminReport } | null;
const reasonLabel = (id: string) => REPORT_REASONS.find((r) => r.id === id)?.label ?? id;

function ReportStatusBadge({ status }: { status: AdminReport["status"] }) {
  const tone =
    status === "open"
      ? "bg-amber-500/14 text-amber-800 dark:text-amber-300"
      : status === "resolved"
        ? "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300"
        : "bg-zinc-500/14 text-zinc-700 dark:text-zinc-300";
  return <Badge className={`capitalize ${tone}`}>{status}</Badge>;
}

/** Live reports from members on real requests. */
export function LiveReportsPage() {
  const query = useLiveQuery(() => adminListReportsAction(), "reports");
  const [q, setQ] = React.useState("");
  const [status, setStatus] = React.useState<"all" | AdminReport["status"]>("open");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<Pending>(null);

  const reports: AdminReport[] = query.status === "ready" ? query.data.items : [];
  const term = q.trim().toLowerCase();
  const rows = reports
    .filter((rep) => status === "all" || rep.status === status)
    .filter(
      (rep) =>
        !term ||
        rep.details.toLowerCase().includes(term) ||
        rep.requestTitle.toLowerCase().includes(term) ||
        rep.reporterName.toLowerCase().includes(term),
    );
  const count = (s: AdminReport["status"]) => reports.filter((r) => r.status === s).length;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        eyebrow="Trust & safety"
        title="Reported requests"
        description="Reports submitted by members about real requests. Review the request, then resolve the report once action is taken, or dismiss it if none is needed."
        actions={<RefreshingHint show={query.refreshing} />}
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatCard label="Open" value={query.status === "ready" ? count("open") : "—"} icon={Flag} tone="warning" />
        <StatCard label="Resolved" value={query.status === "ready" ? count("resolved") : "—"} icon={CheckCircle2} tone="primary" />
        <StatCard label="Dismissed" value={query.status === "ready" ? count("dismissed") : "—"} icon={XCircle} tone="muted" />
      </div>
      <Card className="overflow-hidden">
        <Toolbar>
          <SearchInput value={q} onChange={setQ} placeholder="Search request, reporter or details" label="Search reports" />
          <FilterSelect
            label="Filter by report status"
            value={status}
            onChange={setStatus}
            options={[
              { value: "all", label: "All reports" },
              { value: "open", label: "Open" },
              { value: "resolved", label: "Resolved" },
              { value: "dismissed", label: "Dismissed" },
            ]}
          />
          {query.status === "ready" && <ResultCount shown={rows.length} total={reports.length} noun="reports" />}
        </Toolbar>
        {query.status === "loading" ? (
          <LiveLoading className="p-4" rows={4} label="Loading reports" />
        ) : query.status === "error" ? (
          <LiveError className="m-4" error={query.error} onRetry={query.reload} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Request</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Details</TableHead>
                <TableHead>Reporter</TableHead>
                <TableHead>Reported</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableEmpty colSpan={7} message={status === "open" && !term ? "No open reports. The community is in good shape." : "No reports match your filters."} />
              ) : (
                rows.map((rep) => (
                  <TableRow key={rep.id}>
                    <TableCell className="max-w-60">
                      <button
                        type="button"
                        onClick={() => setOpenId(rep.requestId)}
                        className="truncate text-left font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      >
                        {rep.requestTitle}
                      </button>
                    </TableCell>
                    <TableCell>{reasonLabel(rep.reason)}</TableCell>
                    <TableCell className="max-w-72 whitespace-normal text-muted-foreground">
                      <span className="line-clamp-2">{rep.details || "—"}</span>
                      {rep.resolutionNote && <span className="mt-1 block text-xs">Note: {rep.resolutionNote}</span>}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{rep.reporterName}</TableCell>
                    <TableCell className="text-muted-foreground">{timeAgo(rep.createdAt)}</TableCell>
                    <TableCell>
                      <ReportStatusBadge status={rep.status} />
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <IconAction label="Review request" onClick={() => setOpenId(rep.requestId)}>
                          <Eye />
                        </IconAction>
                        <IconAction label="Mark resolved" disabled={rep.status !== "open"} onClick={() => setPending({ kind: "resolved", report: rep })}>
                          <CheckCircle2 />
                        </IconAction>
                        <IconAction label="Dismiss report" disabled={rep.status !== "open"} onClick={() => setPending({ kind: "dismissed", report: rep })}>
                          <XCircle />
                        </IconAction>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        )}
      </Card>

      <ResolveDialog
        key={pending ? `${pending.kind}-${pending.report.id}` : "closed"}
        pending={pending}
        onClose={() => setPending(null)}
        onDone={() => {
          query.reload();
          announceAdminChange();
        }}
      />
      <RequestDetailDrawer
        requestId={openId}
        onOpenChange={(o) => !o && setOpenId(null)}
        onChanged={query.reload}
      />
    </div>
  );
}

function ResolveDialog({ pending, onClose, onDone }: { pending: Pending; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const resolving = pending?.kind === "resolved";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pending) return;
    const { report, kind } = pending;
    setBusy(true);
    const ok = await runLiveAction(
      () => adminResolveReportAction(report.id, kind, note.trim() || undefined),
      resolving ? "Report resolved" : "Report dismissed",
    );
    setBusy(false);
    if (ok) {
      onClose();
      onDone();
    }
  };

  return (
    <Dialog open={!!pending} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{resolving ? "Mark this report as resolved?" : "Dismiss this report?"}</DialogTitle>
            <DialogDescription>
              {resolving
                ? `Use this once appropriate action has been taken on “${pending?.report.requestTitle ?? ""}”.`
                : "Dismissed reports are kept for the audit trail but need no further action."}{" "}
              The decision is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="report-note">Note (optional, internal)</Label>
            <Textarea id="report-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you checked or did." />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : resolving ? <CheckCircle2 /> : <XCircle />}
              {resolving ? "Resolve" : "Dismiss"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function IconAction({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} disabled={disabled}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
