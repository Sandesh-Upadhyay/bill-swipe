"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  Ban,
  CalendarClock,
  ClipboardList,
  Copy,
  ExternalLink,
  Eye,
  FileImage,
  FileSearch,
  FileText,
  Flag,
  FlagOff,
  History,
  Info,
  Loader2,
  MessageSquareMore,
  Save,
  ShieldAlert,
  UserRound,
  XCircle,
} from "lucide-react";
import {
  adminDecideAction,
  adminDocumentUrlAction,
  adminRecordReviewAction,
  adminRequestDetailAction,
  adminSetFlagAction,
  type AdminRequestDetail,
  type AdminReview,
  type RequestSignals,
} from "@/lib/live/actions/admin";
import { DECISION_REASONS, type DecisionReason, type DocumentMeta } from "@/lib/live/types";
import type { VerificationCheckStatus } from "@/lib/types";
import { DemoAvatar } from "@/components/brand/demo-avatar";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/overlays";
import { Badge, FieldError, NativeSelect, Skeleton, Textarea } from "@/components/ui/basic";
import { Label, Separator, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { CategoryBadge, CountryLabel, VerificationBadge } from "@/components/requests/badges";
import { REPORT_REASONS } from "@/lib/constants";
import { cn, dueLabel, formatCurrency, formatDate, timeAgo } from "@/lib/utils";
import { formatAuditTime } from "@/lib/admin/audit";
import { LiveError, LiveStatusBadge } from "./live-states";
import {
  CHECK_FIELDS,
  CHECK_STATE_LABEL,
  CHECK_STATE_TONE,
  DECISION_LABEL,
  RAW_STATUS_LABEL,
  announceAdminChange,
  decisionReasonLabel,
  fileKindLabel,
  formatBytes,
  runLiveAction,
  useLiveQuery,
  type CheckField,
} from "./use-live";

type DrawerTab = "review" | "details" | "history";
const MIN_MESSAGE = 8;

function Section({ title, icon: Icon, children }: { title: string; icon: typeof FileText; children: React.ReactNode }) {
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Icon className="size-4 text-muted-foreground" aria-hidden /> {title}
      </h3>
      {children}
    </section>
  );
}

const rawStatusLabel = (s: string) => RAW_STATUS_LABEL[s as keyof typeof RAW_STATUS_LABEL] ?? s;
const reportReasonLabel = (id: string) => REPORT_REASONS.find((r) => r.id === id)?.label ?? id;

function allPassed(review: AdminReview | undefined) {
  return !!review && review.identity === "passed" && review.document === "passed" && review.recipient === "passed";
}

/**
 * Live (real data) review drawer for moderators. Loads adminRequestDetailAction and performs every change through the
 * admin Server Actions; the database re-checks admin rights, forbids self-review and writes the audit log.
 */
export function LiveRequestDetailDrawer({
  requestId,
  onOpenChange,
  onChanged,
}: {
  requestId: string | null;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}) {
  const [history, setHistory] = React.useState<string[]>([]);
  const [openedId, setOpenedId] = React.useState(requestId);
  if (openedId !== requestId) {
    setOpenedId(requestId);
    setHistory([]);
  }
  const viewId = history.at(-1) ?? requestId;

  return (
    <Sheet open={!!requestId} onOpenChange={onOpenChange}>
      <SheetContent className="w-full max-w-xl gap-0 p-0 sm:max-w-xl">
        {viewId ? (
          <LiveRequestReview
            key={viewId}
            requestId={viewId}
            canGoBack={history.length > 0}
            onBack={() => setHistory((h) => h.slice(0, -1))}
            onOpenRequest={(id) => id !== viewId && setHistory((h) => [...h, id])}
            onChanged={onChanged}
          />
        ) : (
          <SheetTitle className="sr-only">Request review</SheetTitle>
        )}
      </SheetContent>
    </Sheet>
  );
}

function LiveRequestReview({
  requestId,
  canGoBack,
  onBack,
  onOpenRequest,
  onChanged,
}: {
  requestId: string;
  canGoBack: boolean;
  onBack: () => void;
  onOpenRequest: (id: string) => void;
  onChanged?: () => void;
}) {
  const query = useLiveQuery(() => adminRequestDetailAction(requestId), requestId);
  const [tab, setTab] = React.useState<DrawerTab>("review");
  const { reload } = query;
  const refresh = React.useCallback(() => {
    reload();
    onChanged?.();
    announceAdminChange();
  }, [reload, onChanged]);

  const back = canGoBack ? (
    <Button variant="ghost" size="sm" className="-ml-2 justify-self-start" onClick={onBack}>
      <ArrowLeft /> Back
    </Button>
  ) : null;

  if (query.status === "loading") {
    return (
      <div className="grid gap-4 p-6" aria-busy="true">
        {back}
        <SheetTitle className="sr-only">Loading request</SheetTitle>
        <SheetDescription className="sr-only">Loading the request, its documents and review history.</SheetDescription>
        <div className="flex items-center gap-4">
          <Skeleton className="size-14 rounded-2xl" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        </div>
        <Skeleton className="h-28" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (query.status === "error") {
    return (
      <div className="grid gap-4 p-6">
        {back}
        <SheetTitle>Couldn&apos;t load this request</SheetTitle>
        <SheetDescription className="sr-only">{query.error}</SheetDescription>
        <LiveError error={query.error} onRetry={query.reload} />
      </div>
    );
  }

  const detail = query.data.detail;
  const r = detail.request;

  return (
    <>
      <div className="grid gap-3 border-b p-6 pr-12">
        {back}
        <div className="flex items-start gap-4">
          <DemoAvatar seed={r.image} className="size-14" rounded="2xl" label={r.name} />
          <div className="grid min-w-0 gap-1">
            <SheetTitle className="text-lg leading-snug wrap-anywhere">{r.title}</SheetTitle>
            <SheetDescription className="flex flex-wrap items-center gap-2">
              <span>{detail.requester.name}</span>
              <span aria-hidden>·</span>
              <CountryLabel country={r.country} city={r.city} />
            </SheetDescription>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <LiveStatusBadge status={detail.rawStatus} />
              <VerificationBadge state={r.verification} />
              <CategoryBadge category={r.category} />
              {r.flagged && (
                <Badge className="bg-red-500/12 text-red-700 dark:text-red-300">
                  <Flag /> Flagged
                </Badge>
              )}
              {detail.signals.openReports > 0 && (
                <Badge className="bg-amber-500/14 text-amber-800 dark:text-amber-300">
                  {detail.signals.openReports} open report{detail.signals.openReports === 1 ? "" : "s"}
                </Badge>
              )}
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {query.refreshing ? "Refreshing…" : `Submitted ${timeAgo(r.createdAt)} · last updated ${timeAgo(r.updatedAt)}`}
        </p>
      </div>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 p-6">
        {detail.isOwnRequest && (
          <p role="note" className="flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
            <Ban className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              <strong>This is your own request.</strong> Moderators can&apos;t review, open documents for, flag or decide on their own requests.
              Another moderator needs to handle it.
            </span>
          </p>
        )}

        <DecisionPanel detail={detail} onDone={refresh} />

        <Tabs value={tab} onValueChange={(v) => setTab(v as DrawerTab)} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="review" className="px-2">
              Review
            </TabsTrigger>
            <TabsTrigger value="details" className="px-2">
              Details
            </TabsTrigger>
            <TabsTrigger value="history" className="px-2">
              History ({detail.decisions.length + detail.reviews.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="review" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-7">
            <Section title={`Bill documents (${detail.documents.length})`} icon={FileSearch}>
              <DocumentList documents={detail.documents} disabled={detail.isOwnRequest} onViewed={query.reload} />
            </Section>

            <Separator />

            <Section title="Verification checklist" icon={ClipboardList}>
              <ReviewForm key={detail.reviews[0]?.id ?? "none"} detail={detail} onSaved={refresh} />
            </Section>

            <Separator />

            <Section title="Risk signals" icon={ShieldAlert}>
              <RiskSignals signals={detail.signals} onOpen={onOpenRequest} />
            </Section>
          </TabsContent>

          <TabsContent value="details" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-7">
            <Section title="Request" icon={FileText}>
              <dl className="grid grid-cols-3 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Amount</dt>
                  <dd className="font-medium tabular-nums">{formatCurrency(r.amount, r.currency)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Due</dt>
                  <dd className="font-medium">{formatDate(r.dueDate)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Submitted</dt>
                  <dd className="font-medium">{formatDate(r.createdAt)}</dd>
                </div>
              </dl>
              <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <CalendarClock className="size-3.5" aria-hidden /> {dueLabel(r.dueDate)}
              </p>
              {r.breakdown && r.breakdown.length > 0 && (
                <ul className="divide-y rounded-2xl border text-sm">
                  {r.breakdown.map((b, i) => (
                    <li key={`${b.label}-${i}`} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0 wrap-anywhere">{b.label}</span>
                      <span className="font-medium tabular-nums">{formatCurrency(b.amount, r.currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-sm font-medium wrap-anywhere">{r.summary}</p>
              <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground wrap-anywhere">{r.story}</p>
              {r.adminNote && (
                <p className="rounded-xl bg-sky-500/10 px-3 py-2 text-xs text-sky-900 dark:text-sky-200">
                  <strong>Current message to requester:</strong> {r.adminNote}
                </p>
              )}
            </Section>

            <Section title="Requester" icon={UserRound}>
              <div className="flex items-center justify-between gap-3 rounded-2xl border p-3">
                <div className="flex min-w-0 items-center gap-3">
                  <DemoAvatar seed={detail.requester.id} className="size-10" label={detail.requester.name} />
                  <div className="grid min-w-0 text-sm">
                    <span className="truncate font-medium">{detail.requester.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{detail.requester.email ?? "Email not available"}</span>
                    {detail.signals.requester && (
                      <span className="text-xs text-muted-foreground">
                        Account age {detail.signals.requester.accountAgeDays} day{detail.signals.requester.accountAgeDays === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>
                </div>
                <Badge
                  className={cn(
                    "capitalize",
                    detail.requester.status === "active"
                      ? "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300"
                      : "bg-red-500/12 text-red-700 dark:text-red-300",
                  )}
                >
                  {detail.requester.status}
                </Badge>
              </div>
              <Button asChild variant="ghost" size="sm" className="justify-self-start">
                <Link href="/admin/users">
                  <UserRound /> Manage accounts
                </Link>
              </Button>
            </Section>

            <Section title={`Reports (${detail.reports.length})`} icon={Flag}>
              {detail.reports.length === 0 ? (
                <p className="text-sm text-muted-foreground">No reports for this request.</p>
              ) : (
                <ul className="grid gap-2">
                  {detail.reports.map((rep) => (
                    <li key={rep.id} className="rounded-2xl border p-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{reportReasonLabel(rep.reason)}</span>
                        <Badge variant="muted" className="capitalize">
                          {rep.status}
                        </Badge>
                      </div>
                      {rep.details && <p className="mt-1 text-muted-foreground wrap-anywhere">{rep.details}</p>}
                      <p className="mt-1 text-xs text-muted-foreground">{timeAgo(rep.createdAt)}</p>
                    </li>
                  ))}
                </ul>
              )}
              <Button asChild variant="ghost" size="sm" className="justify-self-start">
                <Link href="/admin/reports">
                  <Flag /> Open reports
                </Link>
              </Button>
            </Section>

            {r.status === "active" && (
              <Button asChild variant="outline">
                <Link href={`/requests/${r.id}`}>
                  <ExternalLink /> Open public request page
                </Link>
              </Button>
            )}
          </TabsContent>

          <TabsContent value="history" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-7">
            <Section title={`Decisions (${detail.decisions.length})`} icon={History}>
              <p className="text-xs text-muted-foreground">Decisions are permanent records and can&apos;t be edited or deleted.</p>
              {detail.decisions.length === 0 ? (
                <p className="text-sm text-muted-foreground">No decisions yet.</p>
              ) : (
                <ol className="grid gap-3" aria-label="Decision history, newest first">
                  {detail.decisions.map((d) => {
                    const Icon = d.decision === "approve" ? BadgeCheck : d.decision === "reject" ? XCircle : MessageSquareMore;
                    const tone =
                      d.decision === "approve"
                        ? "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300"
                        : d.decision === "reject"
                          ? "bg-red-500/12 text-red-700 dark:text-red-300"
                          : "bg-sky-500/12 text-sky-700 dark:text-sky-300";
                    const reason = decisionReasonLabel(d.reasonCode);
                    return (
                      <li key={d.id} className="flex items-start gap-3">
                        <span className={cn("grid size-8 shrink-0 place-items-center rounded-xl", tone)} aria-hidden>
                          <Icon className="size-4" />
                        </span>
                        <div className="grid min-w-0 flex-1 gap-0.5 text-sm">
                          <p className="font-medium">{DECISION_LABEL[d.decision] ?? d.decision}</p>
                          {reason && <p className="text-xs text-muted-foreground">Reason: {reason}</p>}
                          {d.message && <p className="text-muted-foreground wrap-anywhere">“{d.message}”</p>}
                          <time dateTime={d.createdAt} className="text-xs text-muted-foreground">
                            {formatAuditTime(d.createdAt)}
                          </time>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </Section>

            <Separator />

            <Section title={`Reviews (${detail.reviews.length})`} icon={ClipboardList}>
              <ReviewHistory reviews={detail.reviews} />
            </Section>

            <Button asChild variant="ghost" size="sm" className="justify-self-start">
              <Link href="/admin/audit">
                <History /> Open full audit log
              </Link>
            </Button>
          </TabsContent>
        </Tabs>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Decisions and flag
// ---------------------------------------------------------------------------

function DecisionPanel({ detail, onDone }: { detail: AdminRequestDetail; onDone: () => void }) {
  const latest = detail.reviews[0];
  const passed = allPassed(latest);
  const decidable = detail.rawStatus === "pending_review" || detail.rawStatus === "needs_info";
  const own = detail.isOwnRequest;
  const [noteAction, setNoteAction] = React.useState<"reject" | "request_info" | null>(null);
  const [confirmApprove, setConfirmApprove] = React.useState(false);
  const [flagOpen, setFlagOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const unpassed = latest ? CHECK_FIELDS.filter((c) => latest[c.id] !== "passed").map((c) => c.label.toLowerCase()) : [];
  const approveHint = own
    ? "You can't decide on your own request."
    : !decidable
      ? `This request is ${rawStatusLabel(detail.rawStatus).toLowerCase()}. Decisions can only be made while a request is pending review or awaiting more info.`
      : !latest
        ? "Approve unlocks once you save a review with the identity, document and recipient checks all passed."
        : !passed
          ? `The latest review has ${unpassed.join(", ")} not passed. Approve unlocks once a review with all three checks passed is saved.`
          : "The latest review passed all three checks. Approving publishes the request to donors as Moderator-reviewed.";

  const approve = async () => {
    setBusy(true);
    const ok = await runLiveAction(() => adminDecideAction({ requestId: detail.request.id, decision: "approve" }), "Approved — the request is now live as Moderator-reviewed");
    setBusy(false);
    if (ok) onDone();
  };

  return (
    <div className="grid gap-3 rounded-2xl border bg-muted/30 p-4">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={own || !decidable || !passed || busy} onClick={() => setConfirmApprove(true)}>
          <BadgeCheck /> Approve
        </Button>
        <Button size="sm" variant="outline" disabled={own || !decidable || busy} onClick={() => setNoteAction("request_info")}>
          <MessageSquareMore /> Request more info
        </Button>
        <Button size="sm" variant="outline" className="text-destructive" disabled={own || !decidable || busy} onClick={() => setNoteAction("reject")}>
          <XCircle /> Reject
        </Button>
        <Button size="sm" variant="ghost" disabled={own || busy} onClick={() => setFlagOpen(true)}>
          {detail.request.flagged ? <FlagOff /> : <Flag />} {detail.request.flagged ? "Unflag" : "Flag"}
        </Button>
      </div>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>{approveHint}</span>
      </p>
      <p className="text-xs text-muted-foreground">
        Approval means a moderator reviewed the request and its document. It is not an independent identity or financial verification.
      </p>

      <ConfirmDialog
        open={confirmApprove}
        onOpenChange={setConfirmApprove}
        title="Approve this request?"
        description={`“${detail.request.title}” becomes visible to donors with a Moderator-reviewed badge, and ${detail.requester.name} is notified. The decision is recorded permanently in the audit log.`}
        confirmLabel="Approve"
        onConfirm={() => void approve()}
      />
      <DecisionDialog
        key={noteAction ?? "closed"}
        action={noteAction}
        detail={detail}
        onClose={() => setNoteAction(null)}
        onDone={onDone}
      />
      <FlagDialog open={flagOpen} onOpenChange={setFlagOpen} detail={detail} onDone={onDone} />
    </div>
  );
}

function DecisionDialog({
  action,
  detail,
  onClose,
  onDone,
}: {
  action: "reject" | "request_info" | null;
  detail: AdminRequestDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = React.useState<DecisionReason | "">(action === "request_info" ? "missing_information" : "");
  const [message, setMessage] = React.useState("");
  const [submitted, setSubmitted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const trimmed = message.trim();
  const reasonError = submitted && !reason ? "Choose a reason." : undefined;
  const messageError = submitted && trimmed.length < MIN_MESSAGE ? `Write at least ${MIN_MESSAGE} characters so the requester knows what to do.` : undefined;
  const isReject = action === "reject";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!action || !reason || trimmed.length < MIN_MESSAGE) return;
    const decision = action;
    const reasonCode = reason;
    setBusy(true);
    const ok = await runLiveAction(
      () => adminDecideAction({ requestId: detail.request.id, decision, reason: reasonCode, message: trimmed }),
      isReject ? "Request rejected — the requester has been told why" : "More information requested",
    );
    setBusy(false);
    if (ok) {
      onClose();
      onDone();
    }
  };

  return (
    <Dialog open={!!action} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{isReject ? "Reject this request?" : "Ask for more information"}</DialogTitle>
            <DialogDescription>
              {isReject
                ? `“${detail.request.title}” won't be shown to donors. ${detail.requester.name} sees your reason and message.`
                : `“${detail.request.title}” goes back to ${detail.requester.name}, who sees your message and can update the request.`}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="decision-reason">Reason</Label>
            <NativeSelect
              id="decision-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value as DecisionReason | "")}
              aria-invalid={!!reasonError}
              aria-describedby={reasonError ? "decision-reason-error" : undefined}
            >
              <option value="">Choose a reason…</option>
              {DECISION_REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </NativeSelect>
            <FieldError id="decision-reason-error" message={reasonError} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="decision-message">Message to the requester</Label>
            <Textarea
              id="decision-message"
              rows={4}
              maxLength={1000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={isReject ? "Explain why the request can't be approved." : "Explain what's missing or unclear, and what to upload or change."}
              aria-invalid={!!messageError}
              aria-describedby="decision-message-hint decision-message-error"
            />
            <p id="decision-message-hint" className="text-xs text-muted-foreground">
              The requester will see this message. {trimmed.length}/1000 · at least {MIN_MESSAGE} characters.
            </p>
            <FieldError id="decision-message-error" message={messageError} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={isReject ? "destructive" : "default"} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : isReject ? <XCircle /> : <MessageSquareMore />}
              {isReject ? "Reject request" : "Send request for info"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FlagDialog({
  open,
  onOpenChange,
  detail,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  detail: AdminRequestDetail;
  onDone: () => void;
}) {
  const flagged = detail.request.flagged;
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const ok = await runLiveAction(
      () => adminSetFlagAction(detail.request.id, !flagged, reason.trim() || undefined),
      flagged ? "Flag removed" : "Request flagged",
    );
    setBusy(false);
    if (ok) {
      setReason("");
      onOpenChange(false);
      onDone();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{flagged ? "Remove the flag?" : "Flag this request?"}</DialogTitle>
            <DialogDescription>
              {flagged
                ? "The request is no longer marked for moderator attention. The change is recorded in the audit log."
                : "Flagged requests are marked for moderator attention and hidden from donors until unflagged. The change is recorded in the audit log."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="flag-reason">Reason (optional, internal)</Label>
            <Textarea id="flag-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={flagged ? "default" : "destructive"} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : flagged ? <FlagOff /> : <Flag />}
              {flagged ? "Unflag" : "Flag request"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Verification checklist (records a new review each time; reviews are never edited)
// ---------------------------------------------------------------------------

function ReviewForm({ detail, onSaved }: { detail: AdminRequestDetail; onSaved: () => void }) {
  const latest = detail.reviews[0];
  const [checks, setChecks] = React.useState<Record<CheckField, VerificationCheckStatus>>({
    identity: latest?.identity ?? "pending",
    document: latest?.document ?? "pending",
    recipient: latest?.recipient ?? "pending",
  });
  const [notes, setNotes] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const own = detail.isOwnRequest;
  const unchanged = !!latest && CHECK_FIELDS.every((c) => latest[c.id] === checks[c.id]) && !notes.trim();

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const ok = await runLiveAction(
      () => adminRecordReviewAction({ requestId: detail.request.id, ...checks, notes: notes.trim() || undefined }),
      "Review saved",
    );
    setBusy(false);
    if (ok) onSaved();
  };

  return (
    <form onSubmit={save} className="grid gap-4">
      <p className="text-xs text-muted-foreground">
        Record what you checked. Each save adds a new review to the history; earlier reviews are kept unchanged. Approve uses the latest review.
      </p>
      <ul className="grid gap-3">
        {CHECK_FIELDS.map((c) => (
          <li key={c.id} className="grid gap-2 rounded-2xl border p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="grid min-w-0 gap-0.5">
              <span className="text-sm font-medium" id={`check-${c.id}-label`}>
                {c.label}
              </span>
              <span className="text-xs text-muted-foreground">{c.help}</span>
            </div>
            <div role="radiogroup" aria-labelledby={`check-${c.id}-label`} className="flex gap-1">
              {(["pending", "passed", "failed"] as const).map((s) => {
                const active = checks[c.id] === s;
                return (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={own || busy}
                    onClick={() => setChecks((prev) => ({ ...prev, [c.id]: s }))}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
                      active ? cn(CHECK_STATE_TONE[s], "border-transparent") : "text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {CHECK_STATE_LABEL[s]}
                  </button>
                );
              })}
            </div>
          </li>
        ))}
      </ul>
      <div className="grid gap-2">
        <Label htmlFor="review-notes">Notes (internal, optional)</Label>
        <Textarea
          id="review-notes"
          rows={3}
          maxLength={2000}
          value={notes}
          disabled={own || busy}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="What you checked and anything another moderator should know."
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={own || busy || unchanged}>
          {busy ? <Loader2 className="animate-spin" /> : <Save />} Save review
        </Button>
        {latest && (
          <span className="text-xs text-muted-foreground">
            Latest review by {latest.reviewerName}, {timeAgo(latest.createdAt)}
          </span>
        )}
      </div>
    </form>
  );
}

function ReviewHistory({ reviews }: { reviews: AdminReview[] }) {
  if (reviews.length === 0) return <p className="text-sm text-muted-foreground">No reviews recorded yet.</p>;
  return (
    <ol className="grid gap-2" aria-label="Review history, newest first">
      {reviews.map((v, i) => (
        <li key={v.id} className="grid gap-2 rounded-2xl border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {v.reviewerName}
              {i === 0 && <span className="ml-2 text-xs font-normal text-muted-foreground">Latest</span>}
            </span>
            <time dateTime={v.createdAt} className="text-xs text-muted-foreground">
              {formatAuditTime(v.createdAt)}
            </time>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {CHECK_FIELDS.map((c) => (
              <Badge key={c.id} className={CHECK_STATE_TONE[v[c.id]]}>
                {c.label}: {CHECK_STATE_LABEL[v[c.id]]}
              </Badge>
            ))}
            {v.decision && (
              <Badge variant="muted">Used for: {DECISION_LABEL[v.decision as keyof typeof DECISION_LABEL] ?? v.decision}</Badge>
            )}
          </div>
          {v.notes && <p className="text-muted-foreground wrap-anywhere">{v.notes}</p>}
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// Risk signals (computed by the database: admin_request_signals)
// ---------------------------------------------------------------------------

function RiskSignals({ signals, onOpen }: { signals: RequestSignals; onOpen: (id: string) => void }) {
  const rq = signals.requester;
  const items: { tone: "high" | "medium" | "low"; text: string }[] = [];
  if (signals.documentCount === 0) items.push({ tone: "high", text: "No bill document attached." });
  if (signals.openReports > 0) items.push({ tone: "medium", text: `${signals.openReports} open report${signals.openReports === 1 ? "" : "s"} from members.` });
  if (rq) {
    if (rq.status !== "active") items.push({ tone: "high", text: `Requester account is ${rq.status}.` });
    if (rq.accountAgeDays < 7) items.push({ tone: "medium", text: `New account (${rq.accountAgeDays} day${rq.accountAgeDays === 1 ? "" : "s"} old).` });
    if (rq.rejectedRequests > 0) items.push({ tone: "medium", text: `${rq.rejectedRequests} earlier request${rq.rejectedRequests === 1 ? " was" : "s were"} rejected.` });
    if (rq.blockedByCount > 0) items.push({ tone: "medium", text: `Blocked by ${rq.blockedByCount} member${rq.blockedByCount === 1 ? "" : "s"}.` });
  }
  const tone = {
    high: "bg-red-500/12 text-red-700 dark:text-red-300",
    medium: "bg-amber-500/14 text-amber-800 dark:text-amber-300",
    low: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  };

  return (
    <div className="grid gap-4">
      {signals.duplicateDocuments.length > 0 && (
        <div role="alert" className="grid gap-2 rounded-2xl border border-red-500/30 bg-red-500/8 p-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-red-800 dark:text-red-200">
            <Copy className="size-4" aria-hidden /> The same file was uploaded on {signals.duplicateDocuments.length} other request
            {signals.duplicateDocuments.length === 1 ? "" : "s"}
          </p>
          <MatchList matches={signals.duplicateDocuments} onOpen={onOpen} />
        </div>
      )}
      {signals.similarRequests.length > 0 && (
        <div className="grid gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/8 p-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="size-4" aria-hidden /> Similar requests ({signals.similarRequests.length})
          </p>
          <MatchList matches={signals.similarRequests} onOpen={onOpen} />
        </div>
      )}
      {items.length > 0 ? (
        <ul className="grid gap-1.5">
          {items.map((it) => (
            <li key={it.text} className={cn("flex items-start gap-2 rounded-xl px-3 py-2 text-sm", tone[it.tone])}>
              <AlertOctagon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{it.text}</span>
            </li>
          ))}
        </ul>
      ) : (
        signals.duplicateDocuments.length === 0 &&
        signals.similarRequests.length === 0 && <p className="text-sm text-muted-foreground">No risk signals found. Still review the document carefully.</p>
      )}
      {rq && (
        <dl className="grid grid-cols-2 gap-3 rounded-2xl border p-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">Account age</dt>
            <dd className="font-medium tabular-nums">{rq.accountAgeDays}d</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Requests</dt>
            <dd className="font-medium tabular-nums">{rq.totalRequests}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Rejected</dt>
            <dd className="font-medium tabular-nums">{rq.rejectedRequests}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Blocked by</dt>
            <dd className="font-medium tabular-nums">{rq.blockedByCount}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}

function MatchList({ matches, onOpen }: { matches: RequestSignals["duplicateDocuments"]; onOpen: (id: string) => void }) {
  return (
    <ul className="grid gap-1.5">
      {matches.map((m) => (
        <li key={m.requestId} className="flex items-center justify-between gap-2 rounded-xl bg-background/70 px-3 py-2 text-sm">
          <span className="grid min-w-0">
            <span className="truncate font-medium">{m.title}</span>
            <span className="text-xs text-muted-foreground">
              {rawStatusLabel(m.status)} · {m.sameRequester ? "same requester" : "different requester"}
            </span>
          </span>
          <Button variant="ghost" size="sm" onClick={() => onOpen(m.requestId)}>
            Open
          </Button>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Private documents: audited, 60-second signed links
// ---------------------------------------------------------------------------

type Preview = { docId: string; url: string; fileName: string; mimeType: string; expired: boolean };

const DOC_STATUS_LABEL: Record<DocumentMeta["status"], string> = {
  uploaded: "Not yet opened",
  under_review: "Opened by a moderator",
  accepted: "Accepted",
  rejected: "Rejected",
};

function DocumentList({ documents, disabled, onViewed }: { documents: DocumentMeta[]; disabled: boolean; onViewed: () => void }) {
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [loadingId, setLoadingId] = React.useState<string | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const open = async (doc: DocumentMeta) => {
    setLoadingId(doc.id);
    try {
      const res = await adminDocumentUrlAction(doc.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setPreview({ docId: doc.id, url: res.url, fileName: res.fileName, mimeType: res.mimeType, expired: false });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setPreview((p) => (p && p.docId === doc.id ? { ...p, expired: true } : p)), res.expiresIn * 1000);
      onViewed();
    } catch {
      toast.error("Couldn't open this document. Check your connection and try again.");
    } finally {
      setLoadingId(null);
    }
  };

  if (documents.length === 0) {
    return (
      <div className="grid place-items-center gap-2 rounded-2xl border border-dashed px-4 py-8 text-center">
        <FileText className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium">No document attached</p>
        <p className="max-w-xs text-xs text-muted-foreground">Use “Request more info” to ask the requester for their bill before approving.</p>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      <p className="flex items-start gap-2 rounded-2xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-900 dark:text-sky-200">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          Private bill documents. Each preview creates a link that <strong>expires after 60 seconds</strong>, and <strong>every view is recorded</strong>{" "}
          in the audit log under your name. Don&apos;t download or share these files.
        </span>
      </p>
      <ul className="grid gap-2">
        {documents.map((d) => {
          const Icon = d.mimeType.startsWith("image/") ? FileImage : FileText;
          return (
            <li key={d.id} className="flex items-center gap-3 rounded-2xl border p-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted">
                <Icon className="size-4" aria-hidden />
              </span>
              <div className="grid min-w-0 flex-1 text-sm">
                <span className="font-medium break-all">{d.fileName}</span>
                <span className="text-xs text-muted-foreground">
                  {fileKindLabel(d.mimeType)} · {formatBytes(d.sizeBytes)} · {DOC_STATUS_LABEL[d.status] ?? d.status} · uploaded {timeAgo(d.createdAt)}
                </span>
              </div>
              <Button variant="outline" size="sm" disabled={disabled || loadingId !== null} onClick={() => void open(d)}>
                {loadingId === d.id ? <Loader2 className="animate-spin" /> : <Eye />} Preview
              </Button>
            </li>
          );
        })}
      </ul>

      {preview && (
        <div className="grid gap-2 rounded-2xl border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{preview.fileName}</span>
            <div className="flex items-center gap-1">
              {preview.expired ? (
                <span className="text-xs text-muted-foreground">Link expired — preview again to reopen</span>
              ) : (
                <Button asChild variant="ghost" size="sm">
                  <a href={preview.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink /> Open in new tab
                  </a>
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => setPreview(null)}>
                Close
              </Button>
            </div>
          </div>
          {preview.mimeType.startsWith("image/") ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview.url} alt={`Bill document: ${preview.fileName}`} className="max-h-[32rem] w-full rounded-xl border bg-muted object-contain" />
          ) : preview.mimeType === "application/pdf" ? (
            <iframe title={`Bill document: ${preview.fileName}`} src={preview.url} className="h-[32rem] w-full rounded-xl border bg-muted" />
          ) : (
            <p className="text-sm text-muted-foreground">This file type can&apos;t be previewed here. Use “Open in new tab”.</p>
          )}
        </div>
      )}
    </div>
  );
}
