"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, PlugZap, RotateCw } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { PageHeader } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/basic";
import { cn } from "@/lib/utils";
import { STATUS_META } from "@/lib/constants";
import type { OwnRequestRow } from "@/lib/live/types";
import { RAW_STATUS_LABEL } from "./use-live";

/** Skeleton rows for a live list while the first result loads. */
export function LiveLoading({ rows = 4, className, label = "Loading" }: { rows?: number; className?: string; label?: string }) {
  return (
    <div className={cn("grid gap-3", className)} aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-16" />
      ))}
    </div>
  );
}

/** Error state with a retry button, in the existing empty-state style. */
export function LiveError({ error, onRetry, className }: { error: string; onRetry: () => void; className?: string }) {
  return (
    <div role="alert" className={cn("grid place-items-center gap-3 rounded-3xl border border-dashed border-red-500/30 px-6 py-12 text-center", className)}>
      <span className="grid size-12 place-items-center rounded-2xl bg-red-500/10 text-red-700 dark:text-red-300">
        <AlertTriangle className="size-5" aria-hidden />
      </span>
      <p className="text-sm font-medium">Couldn&apos;t load this</p>
      <p className="max-w-sm text-sm text-muted-foreground">{error}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RotateCw /> Try again
      </Button>
    </div>
  );
}

/** Small "refreshing…" hint while a reload keeps the current rows on screen. */
export function RefreshingHint({ show }: { show: boolean }) {
  return (
    <span aria-live="polite" className="text-xs text-muted-foreground">
      {show ? "Refreshing…" : ""}
    </span>
  );
}

/**
 * Shown to a real admin on pages that only exist for the fictional demo data, so they never see
 * demo figures presented as real.
 */
export function NotConnectedPage({
  eyebrow,
  title,
  icon: Icon = PlugZap,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  icon?: LucideIcon;
  description: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="mx-auto grid max-w-5xl gap-6">
      <PageHeader eyebrow={eyebrow} title={title} className="mb-0" />
      <div className="grid place-items-center gap-3 rounded-3xl border border-dashed px-6 py-14 text-center">
        <span className="grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary">
          <Icon className="size-6" aria-hidden />
        </span>
        <h2 className="text-base font-semibold">Not connected to live data yet</h2>
        <div className="max-w-lg text-sm text-muted-foreground">{description}</div>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/admin">Back to overview</Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/admin/verification">Open the review queue</Link>
          </Button>
        </div>
      </div>
      {children}
    </div>
  );
}

/** Status badge for real requests (demo labels such as "Goal reached (simulated)" don't apply). */
export function LiveStatusBadge({ status, className }: { status: OwnRequestRow["status"]; className?: string }) {
  const tone = status === "draft" ? "bg-zinc-500/14 text-zinc-700 dark:text-zinc-300" : STATUS_META[status].tone;
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium", tone, className)}>{RAW_STATUS_LABEL[status]}</span>;
}

/** Notice explaining what a live admin's approval means. */
export function LiveHonestyNote({ className }: { className?: string }) {
  return (
    <p className={cn("rounded-2xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs leading-relaxed text-sky-900 dark:text-sky-200", className)}>
      <strong>Real accounts and real requests.</strong> Approving marks a request as <em>Moderator-reviewed</em>: a BillSwipe moderator looked at
      the request and its bill document. It is not an independent identity or financial verification. BillSwipe processes no payments; donors
      make pledges only.
    </p>
  );
}
