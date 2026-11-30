"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, Bookmark, Heart, RefreshCw, X } from "lucide-react";
import type { BillRequest } from "@/lib/types";
import { discoverFeedAction, savedRequestsAction, setSavedAction, undoSwipeAction } from "@/lib/live/actions/discover";
import { EmptyState, PageContainer, PageHeader } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";
import { RequestCard, RequestCardSkeleton } from "./request-card";

function LiveCardGrid({
  items,
  onRemove,
  removeLabel,
  busyId,
  savedIds,
  onToggleSave,
}: {
  items: BillRequest[];
  onRemove: (r: BillRequest) => void;
  removeLabel: string;
  busyId: string | null;
  savedIds: Set<string>;
  onToggleSave: (r: BillRequest) => void;
}) {
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((r) => (
        <div key={r.id} className="flex flex-col">
          <RequestCard request={r} className="flex-1" saved={savedIds.has(r.id)} onToggleSave={() => onToggleSave(r)} />
          <div className="mt-2 flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => onRemove(r)} disabled={busyId === r.id} aria-label={`${removeLabel}: ${r.title}`}>
              <X /> {removeLabel}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

type Loaded = { key: number; all: BillRequest[]; saved: BillRequest[]; error: string | null };

/** Saved & interested for real accounts: still-public requests only (others show on the donor dashboard). */
export function LiveSavedView() {
  const [reloadKey, setReloadKey] = React.useState(0);
  const [data, setData] = React.useState<Loaded | null>(null);
  const [savedIds, setSavedIds] = React.useState<Set<string> | null>(null);
  const [removedInterest, setRemovedInterest] = React.useState<Set<string>>(new Set());
  const [busyId, setBusyId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [saved, feed] = await Promise.all([
        savedRequestsAction().catch(() => ({ ok: false as const, error: "Couldn't load your list. Check your connection and try again." })),
        discoverFeedAction({ includeSwiped: true }).catch(() => ({ ok: false as const, error: "Couldn't load your list. Check your connection and try again." })),
      ]);
      if (cancelled) return;
      if (!saved.ok || !feed.ok) {
        setData({ key: reloadKey, all: [], saved: [], error: !saved.ok ? saved.error : !feed.ok ? feed.error : null });
        return;
      }
      setData({ key: reloadKey, all: feed.items, saved: saved.items, error: null });
      setSavedIds(new Set(saved.items.map((r) => r.id)));
      setRemovedInterest(new Set());
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const retry = () => setReloadKey((n) => n + 1);
  const ids = savedIds ?? new Set<string>();

  const toggleSave = async (r: BillRequest) => {
    const next = !ids.has(r.id);
    const apply = (on: boolean) =>
      setSavedIds((s) => {
        const copy = new Set(s ?? []);
        if (on) copy.add(r.id);
        else copy.delete(r.id);
        return copy;
      });
    apply(next);
    const res = await setSavedAction(r.id, next);
    if (!res.ok) {
      apply(!next);
      toast.error(res.error);
      return;
    }
    toast.success(next ? "Saved to your list" : "Removed from saved");
  };

  const removeInterest = async (r: BillRequest) => {
    setBusyId(r.id);
    const res = await undoSwipeAction(r.id);
    setBusyId(null);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setRemovedInterest((s) => new Set(s).add(r.id));
    toast.success("Removed — it may appear again in Discover");
  };

  const discoverCta = (
    <Button asChild>
      <Link href="/discover">Go to Discover</Link>
    </Button>
  );

  const saved = data ? data.saved.filter((r) => ids.has(r.id)) : [];
  const interested = data ? data.all.filter((r) => r.live?.mySwipe === "right" && !removedInterest.has(r.id)) : [];

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Your list"
        title="Saved & interested"
        description="Requests you bookmarked or swiped right on. Swiping right only expresses interest — it never charges you."
      />
      {!data || data.key !== reloadKey ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading your list">
          {Array.from({ length: 3 }).map((_, i) => (
            <RequestCardSkeleton key={i} />
          ))}
        </div>
      ) : data.error ? (
        <EmptyState
          icon={AlertTriangle}
          title="Couldn't load your list"
          description={data.error}
          action={
            <Button variant="outline" onClick={retry}>
              <RefreshCw /> Try again
            </Button>
          }
        />
      ) : (
        <Tabs defaultValue="saved">
          <TabsList>
            <TabsTrigger value="saved">
              <Bookmark className="size-4" /> Saved <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{saved.length}</span>
            </TabsTrigger>
            <TabsTrigger value="interested">
              <Heart className="size-4" /> Interested <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{interested.length}</span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="saved" className="mt-6">
            {saved.length === 0 ? (
              <EmptyState icon={Bookmark} title="No saved requests" description="Tap the bookmark on any request card to save it for later." action={discoverCta} />
            ) : (
              <LiveCardGrid
                items={saved}
                removeLabel="Remove"
                busyId={busyId}
                savedIds={ids}
                onToggleSave={(r) => void toggleSave(r)}
                onRemove={(r) => void toggleSave(r)}
              />
            )}
          </TabsContent>
          <TabsContent value="interested" className="mt-6">
            {interested.length === 0 ? (
              <EmptyState icon={Heart} title="No interested requests yet" description="Swipe right on a card in Discover to add it here." action={discoverCta} />
            ) : (
              <LiveCardGrid
                items={interested}
                removeLabel="Not interested"
                busyId={busyId}
                savedIds={ids}
                onToggleSave={(r) => void toggleSave(r)}
                onRemove={(r) => void removeInterest(r)}
              />
            )}
          </TabsContent>
          <p className="mt-6 text-xs text-muted-foreground">
            Only requests that are still open are listed here. Completed, withdrawn or unavailable requests appear on your{" "}
            <Link href="/dashboard/donor" className="text-primary underline-offset-2 hover:underline">
              donor dashboard
            </Link>
            .
          </p>
        </Tabs>
      )}
    </PageContainer>
  );
}
