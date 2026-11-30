"use client";

import * as React from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Info, Loader2 } from "lucide-react";
import type { BillRequest } from "@/lib/types";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/overlays";
import { FieldError, Input, Textarea } from "@/components/ui/basic";
import { Label } from "@/components/ui/primitives";
import { useRequestsStore } from "@/store/requests-store";
import { updateMyRequestAction, type EditRequestFields } from "@/lib/live/actions/requests";

const toDateInput = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
};

type Values = { title: string; city: string; summary: string; story: string; amount: number; dueDate: string };

/** Demo rules (unchanged) and real-account rules (match the server's limits). */
function schemaFor(request: BillRequest): z.ZodType<Values, Values> {
  if (request.isDemo === false) {
    return z.object({
      title: z.string().trim().min(8, "Title needs at least 8 characters").max(80, "Keep the title under 80 characters"),
      city: z.string().trim().min(2, "Enter your town or city").max(60, "Keep it under 60 characters"),
      summary: z.string().trim().min(30, "Write at least 30 characters for the summary").max(220, "Keep the summary under 220 characters"),
      story: z.string().trim().min(120, "Share at least 120 characters").max(2500, "Keep your story under 2,500 characters"),
      amount: z
        .number({ message: "Enter an amount" })
        .positive("Amount must be greater than zero")
        .max(10_000_000, "That amount is too large")
        .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "Use at most 2 decimal places"),
      dueDate: z
        .string()
        .min(1, "Choose a due date")
        .refine((v) => new Date(v).getTime() >= new Date(new Date().toISOString().slice(0, 10)).getTime(), "Due date can't be in the past")
        .refine((v) => new Date(v).getTime() < Date.now() + 365 * 86_400_000, "Due date must be within the next 12 months"),
    });
  }
  return z.object({
    title: z.string().trim().min(6, "Title must be at least 6 characters").max(80, "Keep the title under 80 characters"),
    city: z.string().trim().min(2, "Enter your city").max(60),
    summary: z.string().trim().min(20, "Summary must be at least 20 characters").max(220, "Keep the summary under 220 characters"),
    story: z.string().trim().min(80, "Story must be at least 80 characters").max(2000, "Keep the story under 2000 characters"),
    amount: z
      .number({ message: "Enter an amount" })
      .positive("Amount must be greater than zero")
      .min(Math.max(1, request.amountRaised), `Amount can't be lower than the ${formatCurrency(request.amountRaised, request.currency)} already raised (simulated)`),
    dueDate: z
      .string()
      .min(1, "Choose a due date")
      .refine((v) => new Date(v).getTime() >= new Date(new Date().toISOString().slice(0, 10)).getTime(), "Due date can't be in the past"),
  });
}

export function EditRequestDialog({
  request,
  userId,
  open,
  onOpenChange,
  onSaved,
}: {
  request: BillRequest;
  userId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Called after a successful save (real accounts use it to reload their requests). */
  onSaved?: () => void;
}) {
  const update = useRequestsStore((s) => s.updateRequest);
  const live = request.isDemo === false; // real request (old persisted demo data may lack the flag)

  const schema = React.useMemo(() => schemaFor(request), [request]);

  const defaults = React.useCallback(
    (): Values => ({
      title: request.title,
      city: request.city,
      summary: request.summary,
      story: request.story,
      amount: request.amount,
      dueDate: toDateInput(request.dueDate),
    }),
    [request],
  );

  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: defaults() });
  const { errors, isSubmitting } = form.formState;

  React.useEffect(() => {
    if (open) form.reset(defaults());
  }, [open, defaults, form]);

  const onSubmitLive = async (v: Values) => {
    // Send only what changed: a changed amount clears the itemised breakdown on the server.
    const before = defaults();
    const patch: EditRequestFields = {};
    if (v.title.trim() !== before.title) patch.title = v.title.trim();
    if (v.city.trim() !== before.city) patch.city = v.city.trim();
    if (v.summary.trim() !== before.summary) patch.summary = v.summary.trim();
    if (v.story.trim() !== before.story) patch.story = v.story.trim();
    if (Math.round(v.amount * 100) !== Math.round(before.amount * 100)) patch.amount = Math.round(v.amount * 100) / 100;
    if (v.dueDate !== before.dueDate) patch.dueDate = v.dueDate;
    if (Object.keys(patch).length === 0) {
      toast("No changes to save.");
      onOpenChange(false);
      return;
    }
    let res: Awaited<ReturnType<typeof updateMyRequestAction>>;
    try {
      res = await updateMyRequestAction(request.id, patch);
    } catch {
      res = { ok: false, error: "We couldn't reach BillSwipe. Check your connection and try again." };
    }
    if (!res.ok) {
      const field = res.field as keyof Values | undefined;
      if (field && field in before) form.setError(field, { type: "server", message: res.error });
      toast.error(res.error);
      return;
    }
    toast.success("Changes saved — your request was sent back for review.");
    onOpenChange(false);
    onSaved?.();
  };

  const onSubmit = async (v: Values) => {
    if (live) return onSubmitLive(v);
    await new Promise((r) => setTimeout(r, 400));
    const res = update(
      request.id,
      { ...v, dueDate: new Date(`${v.dueDate}T12:00:00Z`).toISOString() },
      userId,
    );
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success("Changes saved — your request was sent back for demo review.");
    onOpenChange(false);
    onSaved?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-5" noValidate>
          <DialogHeader>
            <DialogTitle>Edit request</DialogTitle>
            <DialogDescription>{live ? "Update the details of your request." : "Update the details of your fictional demo request."}</DialogDescription>
          </DialogHeader>
          <p className="flex items-start gap-2 rounded-xl bg-sky-500/10 px-3 py-2 text-xs text-sky-900 dark:text-sky-200">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            {live ? (
              <span>
                Saving edits sends your request back to a BillSwipe moderator for review. While it&apos;s in review it isn&apos;t shown in Discover.
                {request.breakdown?.length ? " Changing the amount removes your itemised breakdown." : ""}
              </span>
            ) : (
              "Saving edits returns the request to the moderation queue (pending review) before it appears in Discover again."
            )}
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="edit-title">Title</Label>
              <Input id="edit-title" aria-invalid={!!errors.title} {...form.register("title")} />
              <FieldError message={errors.title?.message} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="edit-amount">Amount ({request.currency})</Label>
              <Input
                id="edit-amount"
                type="number"
                inputMode="decimal"
                min={1}
                step={live ? "0.01" : undefined}
                aria-invalid={!!errors.amount}
                {...form.register("amount", { valueAsNumber: true })}
              />
              <FieldError message={errors.amount?.message} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="edit-due">Due date</Label>
              <Input id="edit-due" type="date" aria-invalid={!!errors.dueDate} {...form.register("dueDate")} />
              <FieldError message={errors.dueDate?.message} />
            </div>
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="edit-city">City</Label>
              <Input id="edit-city" aria-invalid={!!errors.city} {...form.register("city")} />
              <FieldError message={errors.city?.message} />
            </div>
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="edit-summary">Short summary</Label>
              <Textarea id="edit-summary" className="min-h-20" aria-invalid={!!errors.summary} {...form.register("summary")} />
              <FieldError message={errors.summary?.message} />
            </div>
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="edit-story">Full story</Label>
              <Textarea id="edit-story" className="min-h-40" aria-invalid={!!errors.story} {...form.register("story")} />
              <FieldError message={errors.story?.message} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="animate-spin" />}
              Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
