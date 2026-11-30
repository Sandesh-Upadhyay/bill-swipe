"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, Ban, Bookmark, Handshake, Heart, Info, Loader2, RefreshCw, Sparkles, Wallet } from "lucide-react";
import type { CurrencyCode } from "@/lib/types";
import { COUNTRY_MAP } from "@/lib/constants";
import { dueLabel, formatDate } from "@/lib/utils";
import {
  listBlockedUsersAction,
  mySupportedRequestsAction,
  unblockUserAction,
  type BlockedUser,
  type SupportedRequest,
} from "@/lib/live/actions/discover";
import type { PledgeStage } from "@/lib/live/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Skeleton } from "@/components/ui/basic";
import { ConfirmDialog } from "@/components/ui/overlays";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";
import { EmptyState, PageContainer, PageHeader, StatCard } from "@/components/layout/page-parts";
import { CategoryBadge } from "@/components/requests/badges";
import { NO_MONEY_MOVES, PledgeStageActions, PledgeStageBadge, pledgeMoney } from "@/components/requests/pledge-dialog";
import { useAuthStore } from "@/store/auth-store";

/*
 * Donor dashboard for real accounts (mySupportedRequestsAction). Amounts are pledges — commitments,
 * never payments — and are only ever totalled within one currency.
 */

const NOT_PUBLIC_LABEL: Record<Exclude<SupportedRequest["publicStatus"], "active">, string> = {
  completed: "Completed request",
  withdrawn: "Withdrawn request",
  unavailable: "Request no longer available",
};

const isActiveStage = (s: PledgeStage) => s === "committed" || s === "payment_pending";

function totalsByCurrency(items: SupportedRequest[]) {
  const m = new Map<CurrencyCode, number>();
  for (const r of items) {
    if (r.pledge && isActiveStage(r.pledge.stage)) m.set(r.currency, (m.get(r.currency) ?? 0) + r.pledge.amount);
  }
  return [...m].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Title + details for a public request, or a neutral label (no details) for one that's no longer public. */
function RequestLine({ item }: { item: SupportedRequest }) {
  if (item.publicStatus !== "active") {
    return (
      <div className="min-w-0">
        <p className="font-medium text-muted-foreground">{NOT_PUBLIC_LABEL[item.publicStatus]}</p>
        <p className="text-xs text-muted-foreground">No longer public, so details are hidden.</p>
      </div>
    );
  }
  const country = COUNTRY_MAP[item.country];
  return (
    <div className="min-w-0">
      <Link href={`/requests/${item.id}`} className="block truncate font-medium hover:text-primary">
        {item.title}
      </Link>
      <p className="text-xs text-muted-foreground">
        {item.city} · {country?.name ?? item.country} · {pledgeMoney(item.amount, item.currency)} requested · {dueLabel(item.dueDate)}
      </p>
    </div>
  );
}

function PledgesCard({ items, onStageChanged }: { items: SupportedRequest[]; onStageChanged: (id: string, stage: "payment_pending" | "cancelled") => void }) {
  const withPledge = items
    .filter((i) => i.pledge)
    .sort((a, b) => {
      const pa = a.pledge!, pb = b.pledge!;
      const act = Number(isActiveStage(pb.stage)) - Number(isActiveStage(pa.stage));
      return act !== 0 ? act : pb.createdAt.localeCompare(pa.createdAt);
    });
  const counts = { committed: 0, payment_pending: 0, cancelled: 0 };
  for (const i of withPledge) {
    const s = i.pledge!.stage;
    if (s === "committed") counts.committed++;
    else if (s === "cancelled") counts.cancelled++;
    else counts.payment_pending++;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Handshake className="size-4 text-primary" /> Pledges
        </CardTitle>
        <CardDescription>
          Pledged → Payment pending (you&apos;re ready to pay once BillSwipe supports payments) → or Cancelled. Nothing is ever charged.
        </CardDescription>
        {withPledge.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1 text-xs">
            <span className="rounded-full bg-muted px-2.5 py-1">Pledged · {counts.committed}</span>
            <span className="rounded-full bg-muted px-2.5 py-1">Payment pending · {counts.payment_pending}</span>
            <span className="rounded-full bg-muted px-2.5 py-1">Cancelled · {counts.cancelled}</span>
          </div>
        )}
      </CardHeader>
      <CardContent>
        {withPledge.length === 0 ? (
          <EmptyState
            icon={Handshake}
            title="No pledges yet"
            description="Open a request and choose “Pledge support” to commit to helping. A pledge isn't a payment."
            className="py-10"
          />
        ) : (
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-3">
            {withPledge.map((item) => {
              const p = item.pledge!;
              return (
                <li key={p.id} className="flex flex-col gap-3 rounded-2xl border p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <RequestLine item={item} />
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-sm font-semibold tabular-nums">{pledgeMoney(p.amount, item.currency)}</span>
                      <PledgeStageBadge stage={p.stage} />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Pledged {formatDate(p.createdAt)}</p>
                    <PledgeStageActions pledge={p} onChanged={(stage) => onStageChanged(item.id, stage)} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function InterestList({ items, empty }: { items: SupportedRequest[]; empty: React.ReactNode }) {
  if (items.length === 0) return <>{empty}</>;
  return (
    <ul className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {items.map((item) => (
        <li key={item.id} className="flex flex-col gap-2 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between">
          <RequestLine item={item} />
          {item.publicStatus === "active" && <CategoryBadge category={item.category} className="shrink-0 self-start sm:self-center" />}
        </li>
      ))}
    </ul>
  );
}

function InterestedSavedCard({ items }: { items: SupportedRequest[] }) {
  const byRecent = [...items].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  const interested = byRecent.filter((i) => i.interested);
  const saved = byRecent.filter((i) => i.saved);
  const cta = (
    <Button asChild>
      <Link href="/discover">Start swiping</Link>
    </Button>
  );
  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="grid gap-1.5">
          <CardTitle>Interested & saved</CardTitle>
          <CardDescription>Swiping right only shows interest. It never charges you.</CardDescription>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href="/saved">Open list</Link>
        </Button>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="interested">
          <TabsList>
            <TabsTrigger value="interested">
              <Heart className="size-4" /> Interested <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{interested.length}</span>
            </TabsTrigger>
            <TabsTrigger value="saved">
              <Bookmark className="size-4" /> Saved <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{saved.length}</span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="interested" className="mt-4">
            <InterestList
              items={interested}
              empty={<EmptyState icon={Heart} title="No interested requests yet" description="Swipe right on a card in Discover to add it here." action={cta} className="py-10" />}
            />
          </TabsContent>
          <TabsContent value="saved" className="mt-4">
            <InterestList
              items={saved}
              empty={<EmptyState icon={Bookmark} title="No saved requests" description="Tap the bookmark on any request to save it for later." action={cta} className="py-10" />}
            />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

/** People you've blocked: you don't see each other's requests. */
export function BlockedPeopleCard() {
  const [reloadKey, setReloadKey] = React.useState(0);
  const [data, setData] = React.useState<{ key: number; items: BlockedUser[]; error: string | null } | null>(null);
  const [pending, setPending] = React.useState<BlockedUser | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const res = await listBlockedUsersAction().catch(() => ({ ok: false as const, error: "Couldn't load blocked people." }));
      if (cancelled) return;
      setData(res.ok ? { key: reloadKey, items: res.items, error: null } : { key: reloadKey, items: [], error: res.error });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const unblock = async (u: BlockedUser) => {
    setBusyId(u.userId);
    const res = await unblockUserAction(u.userId);
    setBusyId(null);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setData((d) => (d ? { ...d, items: d.items.filter((x) => x.userId !== u.userId) } : d));
    toast.success(`${u.name} unblocked`);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Ban className="size-4 text-muted-foreground" /> Blocked people
        </CardTitle>
        <CardDescription>You and the people you block don&apos;t see each other&apos;s requests. They aren&apos;t told.</CardDescription>
      </CardHeader>
      <CardContent>
        {!data || data.key !== reloadKey ? (
          <div className="grid gap-2" aria-busy="true" aria-label="Loading blocked people">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : data.error ? (
          <div role="alert" className="grid gap-2 text-sm">
            <p className="text-muted-foreground">{data.error}</p>
            <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setReloadKey((n) => n + 1)}>
              <RefreshCw /> Try again
            </Button>
          </div>
        ) : data.items.length === 0 ? (
          <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">You haven&apos;t blocked anyone.</p>
        ) : (
          <ul className="grid gap-2">
            {data.items.map((u) => (
              <li key={u.userId} className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{u.name}</p>
                  <p className="text-[11px] text-muted-foreground">Blocked {formatDate(u.blockedAt)}</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setPending(u)} disabled={busyId === u.userId}>
                  {busyId === u.userId && <Loader2 className="animate-spin" />} Unblock
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <ConfirmDialog
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending ? `Unblock ${pending.name}?` : "Unblock?"}
        description="Their open requests can appear in your Discover feed again, and they can see yours."
        confirmLabel="Unblock"
        onConfirm={() => {
          if (pending) void unblock(pending);
          setPending(null);
        }}
      />
    </Card>
  );
}

export function LiveDonorDashboard() {
  const name = useAuthStore((s) => s.session?.name ?? "");
  const [reloadKey, setReloadKey] = React.useState(0);
  const [data, setData] = React.useState<{ key: number; items: SupportedRequest[]; error: string | null } | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const res = await mySupportedRequestsAction().catch(() => ({ ok: false as const, error: "Couldn't load your activity. Check your connection and try again." }));
      if (cancelled) return;
      setData(res.ok ? { key: reloadKey, items: res.items, error: null } : { key: reloadKey, items: [], error: res.error });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const reload = () => setReloadKey((n) => n + 1);
  const items = data?.items ?? [];

  const onStageChanged = (requestId: string, stage: "payment_pending" | "cancelled") => {
    setData((d) =>
      d ? { ...d, items: d.items.map((i) => (i.id === requestId && i.pledge ? { ...i, pledge: { ...i.pledge, stage } } : i)) } : d,
    );
  };

  const totals = totalsByCurrency(items);
  const activePledges = items.filter((i) => i.pledge && isActiveStage(i.pledge.stage)).length;
  const interestedCount = items.filter((i) => i.interested).length;
  const savedCount = items.filter((i) => i.saved).length;

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Donor dashboard"
        title={`Welcome back${name ? `, ${name.split(" ")[0]}` : ""}`}
        description="Track the requests you're interested in, saved and pledged to."
        actions={
          <Button asChild>
            <Link href="/discover">
              <Sparkles /> Discover requests
            </Link>
          </Button>
        }
      />
      <p className="mb-6 flex items-start gap-2 rounded-xl bg-sky-500/10 px-3 py-2 text-xs text-sky-900 dark:text-sky-200">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <span>{NO_MONEY_MOVES}</span>
      </p>

      {!data ? (
        <div className="grid gap-6" aria-busy="true" aria-label="Loading your activity">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
          <Skeleton className="h-72" />
        </div>
      ) : data.error ? (
        <EmptyState
          icon={AlertTriangle}
          title="Couldn't load your activity"
          description={data.error}
          action={
            <Button variant="outline" onClick={reload}>
              <RefreshCw /> Try again
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Pledged (active)"
              value={totals.length === 0 ? "—" : totals.map(([c, v]) => pledgeMoney(v, c)).join(" · ")}
              hint={totals.length > 1 ? "Shown per currency, never combined" : "Commitments, not payments"}
              icon={Wallet}
              tone="primary"
            />
            <StatCard label="Active pledges" value={activePledges} hint="Pledged or payment pending" icon={Handshake} tone="warning" />
            <StatCard label="Interested" value={interestedCount} hint="Requests you swiped right on" icon={Heart} />
            <StatCard label="Saved" value={savedCount} hint="Bookmarked for later" icon={Bookmark} />
          </div>

          {items.length === 0 && (
            <EmptyState
              className="mt-8"
              icon={Heart}
              title="Nothing here yet"
              description="Swipe right on a request in Discover, save one for later, or pledge support to see it here."
              action={
                <Button asChild>
                  <Link href="/discover">Start swiping</Link>
                </Button>
              }
            />
          )}

          <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6">
              <PledgesCard items={items} onStageChanged={onStageChanged} />
              <InterestedSavedCard items={items} />
            </div>
            <div className="grid content-start gap-6 xl:sticky xl:top-24 xl:self-start">
              <BlockedPeopleCard />
            </div>
          </div>
        </>
      )}
    </PageContainer>
  );
}
