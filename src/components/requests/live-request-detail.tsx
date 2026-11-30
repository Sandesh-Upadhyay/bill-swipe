"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CalendarDays,
  FileLock2,
  Handshake,
  Heart,
  Info,
  Link2,
  MapPin,
  RefreshCw,
  SearchX,
  Tag,
  Users,
  Wallet,
} from "lucide-react";
import type { BillRequest, SwipeDirection } from "@/lib/types";
import { CATEGORY_MAP, COUNTRY_MAP } from "@/lib/constants";
import { cn, dueLabel, formatCurrency, formatDate } from "@/lib/utils";
import { getPublicRequestAction, mySupportedRequestsAction, setSavedAction, swipeAction, undoSwipeAction } from "@/lib/live/actions/discover";
import { Button } from "@/components/ui/button";
import { Card, Skeleton } from "@/components/ui/basic";
import { EmptyState, PageContainer } from "@/components/layout/page-parts";
import { CategoryBadge, CountryLabel, VerificationBadge } from "./badges";
import { FundingProgress, Money } from "./money";
import { RequestCover, RequesterAvatar, SaveButton } from "./request-card";
import { ContributeDialog } from "./contribute-dialog";
import { BillBreakdown } from "./bill-breakdown";
import { SafetyMenu } from "./safety-actions";
import { MyPledgePanel, NO_MONEY_MOVES, type MyPledge } from "./pledge-dialog";

export function DetailSkeleton() {
  return (
    <PageContainer aria-busy="true">
      <Skeleton className="mb-6 h-8 w-32" />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="grid gap-6">
          <Skeleton className="h-80 rounded-3xl" />
          <Skeleton className="h-40 rounded-3xl" />
        </div>
        <Skeleton className="h-96 rounded-3xl" />
      </div>
    </PageContainer>
  );
}

type Loaded = { id: string; request: BillRequest | null; pledge: MyPledge | null; error: string | null };

/** Request page for real accounts: moderator-reviewed requests only, via Server Actions. */
export function LiveRequestDetail({ id }: { id: string }) {
  const router = useRouter();
  const [data, setData] = React.useState<Loaded | null>(null);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [contributeOpen, setContributeOpen] = React.useState(false);
  // Optimistic overrides on top of what the server returned.
  const [mySwipe, setMySwipe] = React.useState<{ id: string; value: SwipeDirection | null } | null>(null);
  const [saved, setSaved] = React.useState<{ id: string; value: boolean } | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [res, mine] = await Promise.all([
        getPublicRequestAction(id).catch(() => ({ ok: false as const, error: "Couldn't load this request. Check your connection and try again." })),
        mySupportedRequestsAction().catch(() => ({ ok: false as const, error: "Couldn't load your pledge." })),
      ]);
      if (cancelled) return;
      if (!res.ok) {
        setData({ id, request: null, pledge: null, error: res.error });
        return;
      }
      const item = mine.ok ? mine.items.find((i) => i.id === id) : undefined;
      setData({ id, request: res.request, pledge: item?.pledge ?? null, error: null });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  const reload = () => setReloadKey((n) => n + 1);

  if (!data || data.id !== id) return <DetailSkeleton />;

  if (data.error) {
    return (
      <PageContainer>
        <EmptyState
          icon={AlertTriangle}
          title="Couldn't load this request"
          description={data.error}
          action={
            <Button variant="outline" onClick={reload}>
              <RefreshCw /> Try again
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const request = data.request;
  if (!request) {
    return (
      <PageContainer>
        <EmptyState
          icon={SearchX}
          title="This request isn't available"
          description={
            <>
              It may have been completed or withdrawn, still be waiting for moderator review, or belong to someone you&apos;ve blocked. If it&apos;s
              your own request, manage it from your{" "}
              <Link href="/dashboard/requester" className="text-primary underline-offset-2 hover:underline">
                requester dashboard
              </Link>
              .
            </>
          }
          action={
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => router.back()}>
                Go back
              </Button>
              <Button asChild>
                <Link href="/discover">Discover requests</Link>
              </Button>
            </div>
          }
        />
      </PageContainer>
    );
  }

  const live = request.live;
  const swipeNow = mySwipe?.id === id ? mySwipe.value : (live?.mySwipe ?? null);
  const isSaved = saved?.id === id ? saved.value : !!live?.saved;
  const interested = swipeNow === "right";
  const pledge = data.pledge;
  const activePledge = pledge && (pledge.stage === "committed" || pledge.stage === "payment_pending") ? pledge : null;
  const notPledged = Math.max(0, request.amount - request.amountRaised);
  const interestedCount = live?.interestedCount ?? 0;
  const pledgers = live?.pledgersCount ?? 0;
  const cat = CATEGORY_MAP[request.category];
  const country = COUNTRY_MAP[request.country];

  const toggleInterest = async () => {
    if (busy) return;
    const before = swipeNow;
    setBusy(true);
    setMySwipe({ id, value: interested ? null : "right" });
    let res: { ok: boolean; error?: string };
    if (interested) {
      res = await undoSwipeAction(id);
    } else {
      // A left swipe is replaced by interest: remove it first (one swipe per request).
      if (before === "left") {
        const undone = await undoSwipeAction(id);
        if (!undone.ok) {
          setBusy(false);
          setMySwipe({ id, value: before });
          toast.error(undone.error);
          return;
        }
      }
      res = await swipeAction(id, "right");
    }
    setBusy(false);
    if (!res.ok) {
      setMySwipe({ id, value: before === "left" && !interested ? null : before });
      toast.error(res.error ?? "Something went wrong.");
      return;
    }
    if (interested) toast("Removed from interested");
    else toast.success("Added to your interested list", { description: "This doesn't charge you anything." });
  };

  const toggleSave = async () => {
    const next = !isSaved;
    setSaved({ id, value: next });
    const res = await setSavedAction(id, next);
    if (!res.ok) {
      setSaved({ id, value: !next });
      toast.error(res.error);
      return;
    }
    toast.success(next ? "Saved to your list" : "Removed from saved");
  };

  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success("Link copied to clipboard");
    } catch {
      toast.error("Couldn't copy the link. You can copy it from the address bar.");
    }
  };

  const onStageChanged = (stage: "payment_pending" | "cancelled") => {
    setData((d) => (d && d.pledge ? { ...d, pledge: { ...d.pledge, stage } } : d));
    reload();
  };

  const facts: { icon: typeof Tag; label: string; value: React.ReactNode }[] = [
    { icon: cat.icon, label: "Bill category", value: cat.label },
    { icon: Wallet, label: "Amount requested", value: <Money amount={request.amount} currency={request.currency} /> },
    { icon: Handshake, label: "Pledged so far (no money moved)", value: <Money amount={request.amountRaised} currency={request.currency} /> },
    { icon: Tag, label: "Not yet pledged", value: <Money amount={notPledged} currency={request.currency} /> },
    { icon: MapPin, label: "Country", value: `${country.flag} ${country.name}` },
    { icon: CalendarClock, label: "Due date", value: `${formatDate(request.dueDate)} · ${dueLabel(request.dueDate)}` },
    { icon: Heart, label: "Interested", value: interestedCount },
    { icon: CalendarDays, label: "Published", value: formatDate(live?.publishedAt ?? request.createdAt) },
  ];

  return (
    <PageContainer>
      <div className="mb-6 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={() => (window.history.length > 1 ? router.back() : router.push("/discover"))}>
          <ArrowLeft /> Back
        </Button>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={share}>
            <Link2 /> Share
          </Button>
          <SafetyMenu request={request} onBlocked={() => router.push("/discover")} />
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="grid min-w-0 gap-6">
          <RequestCover request={request} wide className="h-72 rounded-3xl sm:h-80">
            <div className="absolute inset-x-5 top-5 flex flex-wrap items-center gap-2">
              <VerificationBadge state="reviewed" onDark />
            </div>
            <div className="absolute inset-x-5 bottom-5 flex items-end justify-between gap-4 text-white">
              <div className="grid max-w-[70%] gap-1">
                <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-4xl">{request.title}</h1>
                <p className="text-sm text-white/80">
                  by {request.name} · <CountryLabel country={request.country} city={request.city} />
                </p>
              </div>
              <SaveButton requestId={request.id} onDark className="shrink-0" saved={isSaved} onToggle={() => void toggleSave()} />
            </div>
          </RequestCover>

          <Card className="p-6 sm:p-8">
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <CategoryBadge category={request.category} />
              <VerificationBadge state="reviewed" />
            </div>
            <h2 className="text-lg font-semibold">{request.name.split(" ")[0]}&apos;s story</h2>
            <p className="mt-2 text-base font-medium leading-relaxed">{request.summary}</p>
            <div className="mt-4 grid gap-4 text-[15px] leading-relaxed text-muted-foreground">
              {request.story.split(/\n\n+/).map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
            <p className="mt-6 rounded-xl border border-dashed px-4 py-3 text-xs text-muted-foreground">
              Moderator-reviewed means a BillSwipe moderator checked this request and its bill document before publishing it. It isn&apos;t an
              independent identity or financial verification.
            </p>
          </Card>

          <Card className="p-6 sm:p-8">
            <h2 className="mb-5 text-lg font-semibold">About this bill</h2>
            <dl className="grid gap-4 sm:grid-cols-2">
              {facts.map((f) => (
                <div key={f.label} className="flex items-start gap-3 rounded-2xl bg-muted/50 p-4">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-card text-primary shadow-xs">
                    <f.icon className="size-4" />
                  </span>
                  <div>
                    <dt className="text-xs text-muted-foreground">{f.label}</dt>
                    <dd className="mt-0.5 font-medium">{f.value}</dd>
                  </div>
                </div>
              ))}
            </dl>
            <div className="mt-5 flex items-start gap-3 rounded-2xl border p-4 text-sm text-muted-foreground">
              <FileLock2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="text-foreground">Bill documents are private.</strong> Only BillSwipe moderators can see the documents behind this
                request. They&apos;re never shown on public pages or discovery cards.
              </p>
            </div>
          </Card>

          <BillBreakdown request={request} />

          <Card className="p-6 sm:p-8">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Support so far</h2>
                <p className="text-xs text-muted-foreground">Donors stay anonymous to the requester and to each other.</p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium tabular-nums">
                <Users className="size-3.5" /> {pledgers}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">
              {pledgers === 0
                ? "No pledges yet. Pledging is a commitment to help once payments are available — nothing is charged."
                : `${pledgers} ${pledgers === 1 ? "person has" : "people have"} pledged ${formatCurrency(request.amountRaised, request.currency, { decimals: true })} in total, and ${interestedCount} ${interestedCount === 1 ? "is" : "are"} interested. Pledges are commitments; no money has moved.`}
            </p>
          </Card>
        </motion.div>

        {/* Sticky pledge card */}
        <motion.aside
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.08 }}
          className="lg:sticky lg:top-24 lg:self-start"
        >
          <Card className="grid gap-5 p-6">
            <div className="flex items-center gap-3">
              <RequesterAvatar request={request} className="size-12" />
              <div>
                <p className="font-semibold">{request.name}</p>
                <p className="text-xs text-muted-foreground">
                  {request.city} · {country.name}
                </p>
              </div>
            </div>
            <FundingProgress raised={request.amountRaised} goal={request.amount} currency={request.currency} size="lg" pledged />
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-2xl bg-muted/60 p-3">
                <p className="text-[11px] text-muted-foreground">Not yet pledged</p>
                <p className="text-sm font-semibold">{formatCurrency(notPledged, request.currency, { compact: notPledged >= 10000 })}</p>
              </div>
              <div className="rounded-2xl bg-muted/60 p-3">
                <p className="text-[11px] text-muted-foreground">Interested</p>
                <p className="text-sm font-semibold">{interestedCount}</p>
              </div>
              <div className="rounded-2xl bg-muted/60 p-3">
                <p className="text-[11px] text-muted-foreground">Due</p>
                <p className="text-sm font-semibold">{formatDate(request.dueDate, { day: "numeric", month: "short" })}</p>
              </div>
            </div>

            <div className="grid gap-2">
              {pledge && <MyPledgePanel pledge={pledge} currency={request.currency} onChanged={onStageChanged} />}
              {!activePledge && (
                <Button size="lg" onClick={() => setContributeOpen(true)}>
                  <Handshake /> {pledge ? "Make a new pledge" : "Pledge support"}
                </Button>
              )}
              <Button
                variant={interested ? "secondary" : "outline"}
                size="lg"
                onClick={() => void toggleInterest()}
                aria-pressed={interested}
                disabled={busy}
              >
                <Heart className={cn(interested && "fill-current text-primary")} />
                {interested ? "Interested" : "I'm interested"}
              </Button>
            </div>
            <p className="flex items-start gap-2 rounded-xl bg-sky-500/10 px-3 py-2.5 text-xs leading-relaxed text-sky-900 dark:text-sky-200">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              <span>{NO_MONEY_MOVES}</span>
            </p>
          </Card>
        </motion.aside>
      </div>

      <ContributeDialog request={request} open={contributeOpen} onOpenChange={setContributeOpen} onPledged={reload} />
    </PageContainer>
  );
}
