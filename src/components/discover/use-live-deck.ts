"use client";

import * as React from "react";
import { toast } from "sonner";
import type { BillRequest, SwipeDirection } from "@/lib/types";
import { discoverFeedAction, setSavedAction, swipeAction, undoSwipeAction } from "@/lib/live/actions/discover";
import type { DiscoverFilterState } from "./discover-filters";

/*
 * Discover deck for real accounts. Cards come from discoverFeedAction (moderator-reviewed requests only;
 * the server already excludes your own, blocked people and requests you've swiped). Swipes, undo and saves
 * are optimistic and revert with a toast if the server refuses them.
 */

export interface LiveDeck {
  loading: boolean;
  error: string | null;
  reload: () => void;
  queue: BillRequest[];
  totalMatching: number;
  stats: { swiped: number; interested: number; saved: number };
  canUndo: boolean;
  isSaved: (id: string) => boolean;
  /** Optimistic: returns false only if this card was already swiped in this session. */
  swipe: (request: BillRequest, dir: SwipeDirection) => boolean;
  /** Restores the last card swiped in this session (and deletes that swipe on the server). */
  undo: () => { requestId: string; direction: SwipeDirection } | null;
  /** Returns the new saved state. */
  toggleSave: (request: BillRequest) => boolean;
}

type StackEntry = { request: BillRequest; direction: SwipeDirection };

const matchesFilters = (r: BillRequest, f: DiscoverFilterState) =>
  (f.categories.length === 0 || f.categories.includes(r.category)) &&
  (f.countries.length === 0 || f.countries.includes(r.country)) &&
  (f.currencies.length === 0 || f.currencies.includes(r.currency));

export function useLiveDeck(filters: DiscoverFilterState): LiveDeck {
  // The server filters by one category / one country; multi-selects and currencies are applied here.
  const category = filters.categories.length === 1 ? filters.categories[0] : null;
  const country = filters.countries.length === 1 ? filters.countries[0] : null;
  const [reloadToken, setReloadToken] = React.useState(0);
  const requestKey = `${category ?? "*"}|${country ?? "*"}|${reloadToken}`;

  const [feed, setFeed] = React.useState<{ key: string | null; items: BillRequest[]; error: string | null }>({
    key: null,
    items: [],
    error: null,
  });
  /** Cards swiped in this session, most recent last (for undo). */
  const [stack, setStack] = React.useState<StackEntry[]>([]);
  /** Cards brought back by undo or a failed swipe; shown first. */
  const [restored, setRestored] = React.useState<BillRequest[]>([]);
  const [savedOverrides, setSavedOverrides] = React.useState<Record<string, boolean>>({});
  const pendingSwipes = React.useRef(new Map<string, Promise<unknown>>());

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const res = await discoverFeedAction({ category, country }).catch(() => ({
        ok: false as const,
        error: "Couldn't load requests. Check your connection and try again.",
      }));
      if (cancelled) return;
      setFeed(res.ok ? { key: requestKey, items: res.items, error: null } : { key: requestKey, items: [], error: res.error });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [requestKey, category, country]);

  const loading = feed.key !== requestKey;

  const swipedIds = React.useMemo(() => new Set(stack.map((s) => s.request.id)), [stack]);

  const queue = React.useMemo(() => {
    const seen = new Set<string>();
    const out: BillRequest[] = [];
    for (const r of [...restored, ...feed.items]) {
      if (seen.has(r.id) || swipedIds.has(r.id)) continue;
      seen.add(r.id);
      if (matchesFilters(r, filters)) out.push(r);
    }
    return out;
  }, [restored, feed.items, swipedIds, filters]);

  const known = React.useMemo(() => {
    const m = new Map<string, BillRequest>();
    for (const r of [...feed.items, ...restored, ...stack.map((s) => s.request)]) if (!m.has(r.id)) m.set(r.id, r);
    return m;
  }, [feed.items, restored, stack]);

  const isSaved = React.useCallback(
    (id: string) => savedOverrides[id] ?? known.get(id)?.live?.saved ?? false,
    [savedOverrides, known],
  );

  const restore = React.useCallback((request: BillRequest) => {
    setRestored((list) => [request, ...list.filter((r) => r.id !== request.id)]);
  }, []);

  const swipe = React.useCallback(
    (request: BillRequest, dir: SwipeDirection) => {
      if (swipedIds.has(request.id)) return false;
      setStack((s) => [...s, { request, direction: dir }]);
      const revert = (message: string) => {
        setStack((s) => s.filter((e) => e.request.id !== request.id));
        restore(request);
        toast.error(message);
      };
      const p = swipeAction(request.id, dir).then(
        (res) => {
          if (!res.ok) revert(res.error);
        },
        () => revert("Couldn't save your swipe. Check your connection and try again."),
      );
      pendingSwipes.current.set(request.id, p);
      void p.finally(() => {
        if (pendingSwipes.current.get(request.id) === p) pendingSwipes.current.delete(request.id);
      });
      return true;
    },
    [swipedIds, restore],
  );

  const undo = React.useCallback(() => {
    const last = stack[stack.length - 1];
    if (!last) return null;
    setStack((s) => s.filter((e) => e.request.id !== last.request.id));
    restore(last.request);
    const run = async () => {
      // Make sure the swipe has reached the server before deleting it.
      await pendingSwipes.current.get(last.request.id);
      let error: string | null = null;
      try {
        const res = await undoSwipeAction(last.request.id);
        if (!res.ok) error = res.error;
      } catch {
        error = "Couldn't undo that swipe. Check your connection and try again.";
      }
      if (error) {
        setStack((s) => (s.some((e) => e.request.id === last.request.id) ? s : [...s, last]));
        toast.error(error);
      }
    };
    void run();
    return { requestId: last.request.id, direction: last.direction };
  }, [stack, restore]);

  const toggleSave = React.useCallback(
    (request: BillRequest) => {
      const next = !isSaved(request.id);
      setSavedOverrides((o) => ({ ...o, [request.id]: next }));
      const revert = (message: string) => {
        setSavedOverrides((o) => ({ ...o, [request.id]: !next }));
        toast.error(message);
      };
      void setSavedAction(request.id, next).then(
        (res) => {
          if (!res.ok) revert(res.error);
        },
        () => revert("Couldn't update saved. Check your connection and try again."),
      );
      return next;
    },
    [isSaved],
  );

  const savedCount = React.useMemo(() => [...known.keys()].filter((id) => isSaved(id)).length, [known, isSaved]);

  return {
    loading,
    error: loading ? null : feed.error,
    reload: () => setReloadToken((n) => n + 1),
    queue,
    totalMatching: queue.length + stack.filter((s) => matchesFilters(s.request, filters)).length,
    stats: { swiped: stack.length, interested: stack.filter((s) => s.direction === "right").length, saved: savedCount },
    canUndo: stack.length > 0,
    isSaved,
    swipe,
    undo,
    toggleSave,
  };
}
