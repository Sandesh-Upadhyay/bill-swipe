"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bookmark,
  CalendarClock,
  Clock,
  Eye,
  FilePlus2,
  FileText,
  FileWarning,
  Handshake,
  Heart,
  Hourglass,
  ImageIcon,
  Loader2,
  MessageSquareWarning,
  Paperclip,
  Pencil,
  RefreshCw,
  Send,
  Trash2,
  Undo2,
  Users,
} from "lucide-react";
import type { BillRequest, CurrencyCode } from "@/lib/types";
import { CATEGORY_MAP } from "@/lib/constants";
import { cn, dueLabel, formatCurrency, formatDate, percent, toUsd } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/basic";
import { ConfirmDialog } from "@/components/ui/overlays";
import { Progress, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";
import { EmptyState, PageContainer, PageHeader, SimulatedNote, StatCard } from "@/components/layout/page-parts";
import { CategoryBadge, StatusBadge, VerificationBadge } from "@/components/requests/badges";
import {
  discardDraftAction,
  listMyRequestsAction,
  myDocumentUrlAction,
  submitRequestAction,
  withdrawMyRequestAction,
  type MyRequest,
} from "@/lib/live/actions/requests";
import { DECISION_REASONS, PLEDGE_STAGE_LABELS, type DocumentMeta, type Pledge, type RequestDecision } from "@/lib/live/types";
import { ACCEPTED_DOC_TYPES } from "@/components/submit/schema";
import { MAX_LIVE_DOCS, uploadBillDocument } from "@/components/submit/live-upload";
import { EditRequestDialog } from "./edit-request-dialog";
import { StatusTracker } from "./status-tracker";
import { ActivityTimeline, type TimelineEntry } from "./timeline";
import { LIVE_TAB_EMPTY, RequesterWelcome } from "./requester-welcome";

/*
 * Requester dashboard for real accounts. Everything comes from listMyRequestsAction();
 * every change goes through a Server Action and is followed by a reload.
 * Honesty: pledges are promises of support, never payments; donors stay anonymous.
 */

const OFFLINE = "We couldn't reach BillSwipe. Check your connection and try again.";

const DOC_STATUS: Record<DocumentMeta["status"], { label: string; tone: string }> = {
  uploaded: { label: "Uploaded", tone: "bg-muted text-muted-foreground" },
  under_review: { label: "Under review", tone: "bg-amber-500/14 text-amber-800 dark:text-amber-300" },
  accepted: { label: "Accepted", tone: "bg-emerald-500/14 text-emerald-800 dark:text-emerald-300" },
  rejected: { label: "Not accepted", tone: "bg-red-500/12 text-red-700 dark:text-red-300" },
};

const short = (iso: string) => formatDate(iso, { day: "numeric", month: "short" });

export function reasonLabel(code: RequestDecision["reasonCode"]) {
  if (code === "approved") return null;
  return DECISION_REASONS.find((r) => r.value === code)?.label ?? null;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function latestDecision(item: MyRequest) {
  return [...item.decisions].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/* ---------------- Data ---------------- */

type LoadState = { loading: boolean; error?: string; items?: MyRequest[] };

function useMyRequests() {
  const [state, setState] = React.useState<LoadState>({ loading: true });
  const seq = React.useRef(0);

  const fetchItems = React.useCallback(async () => {
    const n = ++seq.current;
    let res: Awaited<ReturnType<typeof listMyRequestsAction>>;
    try {
      res = await listMyRequestsAction();
    } catch {
      res = { ok: false, error: OFFLINE };
    }
    if (n !== seq.current) return; // a newer load is on its way
    if (res.ok) setState({ loading: false, items: res.items });
    else {
      const error = res.error;
      setState((s) => ({ loading: false, items: s.items, error }));
    }
  }, []);

  React.useEffect(() => {
    // Initial load (state updates happen after the server responds, never synchronously here).
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void fetchItems();
    });
    return () => {
      cancelled = true;
    };
  }, [fetchItems]);

  const retry = React.useCallback(() => {
    setState((s) => ({ ...s, loading: true, error: undefined }));
    void fetchItems();
  }, [fetchItems]);

  return { ...state, reload: fetchItems, retry };
}

/* ---------------- Money helpers ---------------- */

function MoneyStat({ items, pick }: { items: BillRequest[]; pick: (r: BillRequest) => number }) {
  const currencies = [...new Set(items.map((r) => r.currency))];
  if (currencies.length <= 1) {
    const cur: CurrencyCode = currencies[0] ?? "USD";
    return <>{formatCurrency(items.reduce((s, r) => s + pick(r), 0), cur)}</>;
  }
  return <>≈ {formatCurrency(items.reduce((s, r) => s + toUsd(pick(r), r.currency), 0), "USD")}</>;
}

function perCurrencyHint(items: BillRequest[], pick: (r: BillRequest) => number, base: string) {
  const currencies = [...new Set(items.map((r) => r.currency))];
  if (currencies.length <= 1) return base;
  const parts = currencies.map((c) => formatCurrency(items.filter((r) => r.currency === c).reduce((s, r) => s + pick(r), 0), c));
  return `≈ USD at fixed rates, not live exchange rates · ${parts.join(" + ")}`;
}

const pledged = (r: BillRequest) => r.live?.pledgedTotal ?? r.amountRaised;

/* ---------------- Dashboard ---------------- */

const TABS = [
  { id: "active", label: "Active", match: (r: BillRequest) => r.status === "active" },
  { id: "pending", label: "Pending review", match: (r: BillRequest) => r.status === "pending_review" || r.status === "needs_info" },
  { id: "completed", label: "Completed", match: (r: BillRequest) => r.status === "completed" },
  { id: "closed", label: "Withdrawn / rejected", match: (r: BillRequest) => r.status === "withdrawn" || r.status === "rejected" },
] as const;

export function LiveRequesterDashboard({ name, userId }: { name: string; userId: string }) {
  const { loading, error, items, reload, retry } = useMyRequests();
  const first = name.split(" ")[0] || name;

  const drafts = React.useMemo(() => (items ?? []).filter((i) => i.isDraft), [items]);
  const submitted = React.useMemo(() => (items ?? []).filter((i) => !i.isDraft), [items]);
  const requests = React.useMemo(() => submitted.map((i) => i.request), [submitted]);
  const counted = requests.filter((r) => r.status !== "withdrawn" && r.status !== "rejected");
  const count = (fn: (r: BillRequest) => boolean) => requests.filter(fn).length;
  const interested = requests.reduce((s, r) => s + (r.live?.interestedCount ?? 0), 0);
  const saves = submitted.reduce((s, i) => s + i.savesCount, 0);

  const [tab, setTab] = React.useState<string | null>(null);
  const defaultTab = TABS.find((t) => count(t.match) > 0)?.id ?? "active";

  const header = (
    <>
      <PageHeader
        eyebrow="Requester dashboard"
        title={`Hi ${first}, here's where things stand`}
        description="Manage your bill requests, respond to moderators and follow the support donors have pledged."
        actions={
          <Button asChild>
            <Link href="/submit">
              <FilePlus2 /> Submit a new bill
            </Link>
          </Button>
        }
      />
      <SimulatedNote className="mb-6">
        Pledges are promises of support, not payments. BillSwipe doesn&apos;t process payments, so no money has been collected or paid out
        through BillSwipe.
      </SimulatedNote>
    </>
  );

  if (loading && !items) {
    return (
      <PageContainer>
        {header}
        <div className="grid gap-4" aria-busy="true" aria-label="Loading your requests">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
          <Skeleton className="h-64" />
          <Skeleton className="h-64" />
        </div>
      </PageContainer>
    );
  }

  if (!items) {
    return (
      <PageContainer>
        {header}
        <EmptyState
          icon={AlertTriangle}
          title="We couldn't load your requests"
          description={error ?? OFFLINE}
          action={
            <Button variant="outline" onClick={retry} disabled={loading}>
              {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />} Try again
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      {header}

      {error && (
        <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/40 bg-destructive/8 p-3 text-sm">
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-destructive" /> Couldn&apos;t refresh: {error}
          </span>
          <Button size="sm" variant="outline" onClick={retry} disabled={loading}>
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />} Try again
          </Button>
        </div>
      )}

      {drafts.length > 0 && (
        <section aria-labelledby="drafts-heading" className="mb-10 grid gap-4">
          <div className="grid gap-1">
            <h2 id="drafts-heading" className="text-lg font-semibold tracking-tight">
              Incomplete — not submitted
            </h2>
            <p className="text-sm text-muted-foreground">
              These were started but never reached the moderators. Add a document and submit, or discard them. Drafts count towards your open
              requests.
            </p>
          </div>
          {drafts.map((d) => (
            <LiveRequestCard key={d.request.id} item={d} userId={userId} onChanged={reload} />
          ))}
        </section>
      )}

      {submitted.length === 0 ? (
        drafts.length === 0 && <RequesterWelcome name={first} live />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard
              label="Total amount requested"
              value={<MoneyStat items={counted} pick={(r) => r.amount} />}
              hint={perCurrencyHint(counted, (r) => r.amount, "Across your open and completed requests")}
              icon={FileText}
            />
            <StatCard
              label="Pledged so far"
              value={<MoneyStat items={counted} pick={pledged} />}
              hint={perCurrencyHint(counted, pledged, "Promises of support — no money has moved")}
              icon={Handshake}
              tone="primary"
            />
            <StatCard label="Interested donors" value={interested} hint="Donors who swiped right on your requests" icon={Heart} tone="primary" />
            <StatCard label="Active requests" value={count(TABS[0].match)} hint="Visible in Discover" icon={Clock} tone="primary" />
            <StatCard label="Pending review" value={count(TABS[1].match)} hint="Including requests needing more info" icon={Hourglass} tone="warning" />
            <StatCard label="Saved by donors" value={saves} hint="Times donors saved your requests" icon={Bookmark} />
          </div>

          <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <section aria-labelledby="my-requests">
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2 id="my-requests" className="text-lg font-semibold tracking-tight">
                  My requests
                </h2>
                <Button size="sm" variant="ghost" onClick={() => void reload()} aria-label="Refresh my requests">
                  <RefreshCw /> Refresh
                </Button>
              </div>
              <Tabs value={tab ?? defaultTab} onValueChange={(v) => setTab(String(v))}>
                <div className="-mx-1 overflow-x-auto px-1 pb-1 scrollbar-none">
                  <TabsList>
                    {TABS.map((t) => (
                      <TabsTrigger key={t.id} value={t.id}>
                        {t.label}
                        <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{count(t.match)}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
                {TABS.map((t) => {
                  const list = submitted.filter((i) => t.match(i.request));
                  return (
                    <TabsContent key={t.id} value={t.id} className="mt-5 grid gap-4">
                      {list.length === 0 ? (
                        <EmptyState
                          icon={FileText}
                          title={LIVE_TAB_EMPTY[t.id].title}
                          description={LIVE_TAB_EMPTY[t.id].description}
                          className="py-10"
                          action={
                            t.id !== "closed" ? (
                              <Button asChild variant="outline" size="sm">
                                <Link href="/submit">
                                  <FilePlus2 /> Submit a bill
                                </Link>
                              </Button>
                            ) : undefined
                          }
                        />
                      ) : (
                        list.map((i) => <LiveRequestCard key={i.request.id} item={i} userId={userId} onChanged={reload} />)
                      )}
                    </TabsContent>
                  );
                })}
              </Tabs>
            </section>
            <aside>
              <LiveActivityFeed items={submitted} />
            </aside>
          </div>
        </>
      )}
    </PageContainer>
  );
}

/* ---------------- Request card ---------------- */

function LiveStatusBadge({ item }: { item: MyRequest }) {
  if (item.isDraft) {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-500/14 px-2.5 py-1 text-xs font-medium text-amber-800 dark:text-amber-300">
        Incomplete — not submitted
      </span>
    );
  }
  if (item.request.status === "completed") {
    return (
      <span className="inline-flex items-center rounded-full bg-teal-500/14 px-2.5 py-1 text-xs font-medium text-teal-800 dark:text-teal-300">Completed</span>
    );
  }
  return <StatusBadge status={item.request.status} />;
}

export function LiveRequestCard({ item, userId, onChanged }: { item: MyRequest; userId: string; onChanged: () => Promise<void> | void }) {
  const r = item.request;
  const cat = CATEGORY_MAP[r.category];
  const CatIcon = cat.icon;
  const latest = latestDecision(item);
  const [editOpen, setEditOpen] = React.useState(false);
  const [withdrawOpen, setWithdrawOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const [busy, setBusy] = React.useState<null | "withdraw" | "discard" | "submit" | "upload">(null);
  const [uploadNote, setUploadNote] = React.useState<string | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const status = r.status;
  // Drafts aren't edited here (discard and start again); edits to submitted requests send them back to review.
  const canEdit = !item.isDraft && (status === "pending_review" || status === "needs_info" || status === "active");
  const canWithdraw = !item.isDraft && (status === "pending_review" || status === "needs_info" || status === "active");
  const canAddDocs = (item.isDraft || status === "needs_info") && item.documents.length < MAX_LIVE_DOCS;
  const canSubmit = item.isDraft || status === "needs_info";
  const showEngagement = !item.isDraft && (status === "active" || status === "completed" || !!r.live?.publishedAt || item.pledges.length > 0);
  const pledgedTotal = pledged(r);
  const pct = percent(pledgedTotal, r.amount);

  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<{ ok: true } | { ok: false; error: string }>, success: string) => {
    setBusy(kind);
    let res: { ok: true } | { ok: false; error: string };
    try {
      res = await fn();
    } catch {
      res = { ok: false, error: OFFLINE };
    }
    setBusy(null);
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    toast.success(success);
    await onChanged();
    return true;
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files).slice(0, MAX_LIVE_DOCS - item.documents.length);
    if (fileRef.current) fileRef.current.value = "";
    setBusy("upload");
    let added = 0;
    for (let i = 0; i < list.length; i++) {
      setUploadNote(list.length > 1 ? `Uploading ${i + 1} of ${list.length}…` : "Uploading…");
      let res: Awaited<ReturnType<typeof uploadBillDocument>>;
      try {
        res = await uploadBillDocument(userId, r.id, list[i]);
      } catch {
        res = { ok: false, error: OFFLINE };
      }
      if (!res.ok) {
        toast.error(res.error);
        break;
      }
      added++;
    }
    setUploadNote(null);
    setBusy(null);
    if (added > 0) {
      toast.success(added === 1 ? "Document added" : `${added} documents added`, {
        description: canSubmit ? (item.isDraft ? "Submit the request when you're ready." : "Resubmit the request when you're ready.") : undefined,
      });
      await onChanged();
    }
    if (files.length > list.length) toast(`A request can have up to ${MAX_LIVE_DOCS} documents. Some files weren't added.`);
  };

  return (
    <article className="grid gap-4 rounded-3xl border bg-card p-5 shadow-soft" aria-labelledby={`req-${r.id}-title`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <span className={cn("grid size-14 shrink-0 place-items-center rounded-2xl", cat.tone)} aria-hidden>
          <CatIcon className="size-6" />
        </span>
        <div className="grid min-w-0 flex-1 gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <LiveStatusBadge item={item} />
            {r.verification === "reviewed" && <VerificationBadge state="reviewed" />}
            <CategoryBadge category={r.category} />
          </div>
          <h3 id={`req-${r.id}-title`} className="break-words font-semibold leading-snug tracking-tight">
            {r.title}
          </h3>
          <p className="line-clamp-2 text-sm text-muted-foreground">{r.summary}</p>
        </div>
      </div>

      {(status === "needs_info" || status === "rejected") && !item.isDraft && (latest?.message || r.adminNote) && (
        <div
          className={cn(
            "grid gap-1 rounded-xl px-3 py-2 text-sm",
            status === "needs_info" ? "bg-sky-500/10 text-sky-900 dark:text-sky-200" : "bg-red-500/10 text-red-800 dark:text-red-200",
          )}
        >
          <p className="flex items-start gap-2">
            <MessageSquareWarning className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">
              <strong>{status === "needs_info" ? "Moderator request:" : "Moderator decision:"}</strong> {latest?.message ?? r.adminNote}
            </span>
          </p>
          {latest && reasonLabel(latest.reasonCode) && (
            <p className="pl-6 text-xs opacity-90">
              Reason: {reasonLabel(latest.reasonCode)} · {short(latest.createdAt)}
            </p>
          )}
        </div>
      )}

      <StatusTracker
        request={r}
        live={{ isDraft: item.isDraft, decisions: item.decisions, publishedAt: r.live?.publishedAt, pledgedTotal }}
      />

      {showEngagement ? (
        <div className="grid gap-2">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="font-semibold">
              {formatCurrency(pledgedTotal, r.currency)} pledged
              <span className="ml-1 font-normal text-muted-foreground">of {formatCurrency(r.amount, r.currency)}</span>
            </span>
            <span className="text-xs font-medium tabular-nums text-muted-foreground">{pct}%</span>
          </div>
          <Progress
            value={pct}
            aria-label={`${pct}% of the amount pledged. Pledges are promises, not payments.`}
            indicatorClassName="bg-gradient-to-r from-primary to-mint"
          />
        </div>
      ) : (
        !item.isDraft &&
        status !== "rejected" &&
        status !== "withdrawn" && <p className="text-xs text-muted-foreground">Donors can see and pledge to your request once a moderator approves it.</p>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {!item.isDraft && (
          <>
            <span className="inline-flex items-center gap-1.5">
              <Heart className="size-3.5" /> {r.live?.interestedCount ?? 0} interested
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Users className="size-3.5" /> {r.live?.pledgersCount ?? 0} {(r.live?.pledgersCount ?? 0) === 1 ? "pledger" : "pledgers"}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Bookmark className="size-3.5" /> {item.savesCount} saved
            </span>
          </>
        )}
        <span className="inline-flex items-center gap-1.5">
          <CalendarClock className="size-3.5" /> {dueLabel(r.dueDate + (r.dueDate.length === 10 ? "T12:00:00" : ""))}
        </span>
      </div>

      {item.pledges.length > 0 && <PledgesList pledges={item.pledges} />}

      <DocumentsList documents={item.documents} />

      {canSubmit && (
        <div className="grid gap-3 rounded-2xl border border-dashed p-3 sm:p-4">
          <p className="text-sm">
            {item.isDraft
              ? item.documents.length
                ? "This request hasn't been sent to the moderators yet."
                : "Add at least one bill document, then submit this request for review."
              : "Answer the moderator: edit the details or add another document, then resubmit. Editing details sends it back to review straight away."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={ACCEPTED_DOC_TYPES.join(",")}
              className="sr-only"
              tabIndex={-1}
              aria-label="Add a bill document"
              onChange={(e) => void onFiles(e.target.files)}
            />
            {canAddDocs && (
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => fileRef.current?.click()}>
                {busy === "upload" ? <Loader2 className="animate-spin" /> : <Paperclip />} {item.documents.length ? "Add another document" : "Add a document"}
              </Button>
            )}
            <Button
              size="sm"
              disabled={!!busy || item.documents.length === 0}
              onClick={() => void run("submit", () => submitRequestAction(r.id), "Submitted for review")}
            >
              {busy === "submit" ? <Loader2 className="animate-spin" /> : <Send />} {item.isDraft ? "Submit for review" : "Resubmit for review"}
            </Button>
            {uploadNote && (
              <span role="status" className="text-xs text-muted-foreground">
                {uploadNote}
              </span>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">PDF, PNG, JPEG or WebP · up to 10 MB each · {item.documents.length}/{MAX_LIVE_DOCS} documents</p>
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
        <div className="flex flex-wrap gap-2">
          {status === "active" && !item.isDraft && (
            <Button asChild size="sm" variant="outline">
              <Link href={`/requests/${r.id}`}>
                <Eye /> View
              </Link>
            </Button>
          )}
          {canEdit && (
            <Button size="sm" variant="outline" onClick={() => setEditOpen(true)} disabled={!!busy}>
              <Pencil /> Edit
            </Button>
          )}
          {canWithdraw && (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => setWithdrawOpen(true)}
              disabled={!!busy}
            >
              {busy === "withdraw" ? <Loader2 className="animate-spin" /> : <Undo2 />} Withdraw
            </Button>
          )}
          {item.isDraft && (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => setDiscardOpen(true)}
              disabled={!!busy}
            >
              {busy === "discard" ? <Loader2 className="animate-spin" /> : <Trash2 />} Discard draft
            </Button>
          )}
        </div>
      </div>

      {canEdit && <EditRequestDialog request={r} userId={userId} open={editOpen} onOpenChange={setEditOpen} onSaved={() => void onChanged()} />}
      <ConfirmDialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        title="Withdraw this request?"
        description="It will be hidden from donors and removed from review. Pledges made so far stay in your history. This can't be undone."
        confirmLabel="Withdraw request"
        destructive
        onConfirm={() => void run("withdraw", () => withdrawMyRequestAction(r.id), "Request withdrawn")}
      />
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard this draft?"
        description="The draft and any documents you uploaded for it are deleted. This can't be undone."
        confirmLabel="Discard draft"
        destructive
        onConfirm={() => void run("discard", () => discardDraftAction(r.id), "Draft discarded")}
      />
    </article>
  );
}

/* ---------------- Pledges ---------------- */

const STAGE_TONE: Record<Pledge["stage"], string> = {
  committed: "bg-primary/12 text-primary",
  payment_pending: "bg-amber-500/14 text-amber-800 dark:text-amber-300",
  paid: "bg-emerald-500/14 text-emerald-800 dark:text-emerald-300",
  cancelled: "bg-muted text-muted-foreground",
};

function PledgesList({ pledges }: { pledges: Pledge[] }) {
  const open = pledges.filter((p) => p.stage !== "cancelled").length;
  return (
    <details className="group rounded-2xl border p-3 sm:px-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <Handshake className="size-4 text-primary" /> Pledges ({open}
          {open !== pledges.length ? ` of ${pledges.length}` : ""})
        </span>
        <span className="text-xs font-normal text-muted-foreground group-open:hidden">Show</span>
        <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">Hide</span>
      </summary>
      <p className="mt-2 text-xs text-muted-foreground">Donors stay anonymous. A pledge is a promise of support, not a payment.</p>
      <ul className="mt-3 grid gap-2.5">
        {pledges.map((p) => (
          <li key={p.id} className="grid gap-1 rounded-xl bg-muted/40 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-medium">Anonymous donor</span> pledged{" "}
                <strong className={cn("font-semibold", p.stage === "cancelled" && "line-through opacity-70")}>{formatCurrency(p.amount, p.currency)}</strong>
              </span>
              <span className="flex items-center gap-2">
                <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", STAGE_TONE[p.stage])}>{PLEDGE_STAGE_LABELS[p.stage]}</span>
                <time dateTime={p.createdAt} className="text-xs text-muted-foreground">
                  {short(p.createdAt)}
                </time>
              </span>
            </div>
            {p.message && <p className="break-words text-xs italic text-muted-foreground">&ldquo;{p.message}&rdquo;</p>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/* ---------------- Documents ---------------- */

function DocumentsList({ documents }: { documents: DocumentMeta[] }) {
  const [opening, setOpening] = React.useState<string | null>(null);

  if (documents.length === 0) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <FileWarning className="size-3.5 shrink-0" /> No bill documents attached.
      </p>
    );
  }

  const view = async (doc: DocumentMeta) => {
    // Open the tab now (inside the click) so pop-up blockers allow it, then point it at the short-lived link.
    const w = window.open("", "_blank");
    if (w) w.opener = null;
    setOpening(doc.id);
    let res: Awaited<ReturnType<typeof myDocumentUrlAction>>;
    try {
      res = await myDocumentUrlAction(doc.id);
    } catch {
      res = { ok: false, error: OFFLINE };
    }
    setOpening(null);
    if (!res.ok) {
      w?.close();
      toast.error(res.error);
      return;
    }
    if (w) w.location.href = res.url;
    else {
      const url = res.url;
      toast("Your document is ready", {
        description: "The link works for about a minute.",
        action: { label: "Open", onClick: () => window.open(url, "_blank", "noopener,noreferrer") },
      });
    }
  };

  return (
    <div className="grid gap-2">
      <p className="text-xs font-medium text-muted-foreground">Your documents · private to you and BillSwipe moderators</p>
      <ul className="grid gap-2">
        {documents.map((d) => (
          <li key={d.id} className="flex min-w-0 items-center gap-3 rounded-xl border px-3 py-2">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden>
              {d.mimeType === "application/pdf" ? <FileText className="size-4" /> : <ImageIcon className="size-4" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium" title={d.fileName}>
                {d.fileName}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatBytes(d.sizeBytes)} · added {short(d.createdAt)}
              </p>
            </div>
            <span className={cn("hidden shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline", DOC_STATUS[d.status].tone)}>
              {DOC_STATUS[d.status].label}
            </span>
            <Button size="sm" variant="ghost" onClick={() => void view(d)} disabled={opening === d.id} aria-label={`View ${d.fileName} in a new tab`}>
              {opening === d.id ? <Loader2 className="animate-spin" /> : <Eye />} View
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------- Activity ---------------- */

function LiveActivityFeed({ items }: { items: MyRequest[] }) {
  const entries: TimelineEntry[] = React.useMemo(() => {
    const out: TimelineEntry[] = [];
    for (const { request: r, decisions, pledges } of items) {
      const href = r.status === "active" ? `/requests/${r.id}` : undefined;
      const title = <>&ldquo;{r.title}&rdquo;</>;
      out.push({ id: `${r.id}-created`, kind: "created", createdAt: r.createdAt, text: <>You submitted {title}</> });
      for (const d of decisions) {
        const reason = reasonLabel(d.reasonCode);
        if (d.decision === "approve") {
          out.push({ id: d.id, kind: "approved", createdAt: d.createdAt, href, text: <>A moderator approved {title}</> });
        } else {
          out.push({
            id: d.id,
            kind: d.decision === "reject" ? "rejected" : "info",
            createdAt: d.createdAt,
            text: (
              <>
                {d.decision === "reject" ? <>A moderator didn&apos;t approve {title}</> : <>A moderator asked for more information on {title}</>}
                {reason && <span className="text-muted-foreground"> · {reason}</span>}
                {d.message && <span className="mt-0.5 block break-words text-xs text-muted-foreground">&ldquo;{d.message}&rdquo;</span>}
              </>
            ),
          });
        }
      }
      if (r.live?.publishedAt) {
        out.push({ id: `${r.id}-published`, kind: "published", createdAt: r.live.publishedAt, href, text: <>{title} went live in Discover</> });
      }
      for (const p of pledges) {
        out.push({
          id: p.id,
          kind: p.stage === "cancelled" ? "cancelled" : "pledge",
          createdAt: p.createdAt,
          href,
          text: (
            <>
              An anonymous donor pledged <strong className="font-medium">{formatCurrency(p.amount, p.currency)}</strong> to {title}
              {p.stage !== "committed" && <span className="text-muted-foreground"> · {PLEDGE_STAGE_LABELS[p.stage]}</span>}
            </>
          ),
        });
      }
    }
    return out;
  }, [items]);

  return (
    <ActivityTimeline
      description="Updates on your requests. Pledges are promises of support, not payments."
      entries={entries}
      emptyText="Submissions, moderator decisions and pledges will show up here."
    />
  );
}
