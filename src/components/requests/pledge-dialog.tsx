"use client";

import * as React from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { CheckCircle2, Clock, Handshake, Info, Loader2, X } from "lucide-react";
import type { BillRequest, CurrencyCode } from "@/lib/types";
import { PRESET_AMOUNTS } from "@/lib/constants";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { PLEDGE_STAGE_LABELS, type PledgeStage } from "@/lib/live/types";
import { pledgeAction, setPledgeStageAction } from "@/lib/live/actions/discover";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/overlays";
import { FieldError, Input, Textarea } from "@/components/ui/basic";
import { Label } from "@/components/ui/primitives";

/*
 * Real accounts: a pledge is a commitment to help, not a payment. BillSwipe doesn't process payments yet,
 * so no money moves. Stages: Pledged → Payment pending (ready to pay once payments exist) → Cancelled.
 * "Paid" can't happen, and is never offered here.
 */

export interface MyPledge {
  id: string;
  amount: number;
  stage: PledgeStage;
  createdAt: string;
}

export const pledgeMoney = (amount: number, currency: CurrencyCode) => formatCurrency(amount, currency, { decimals: true });

/** Never shows "Paid": that stage can't be reached until real payments exist. */
export const pledgeStageLabel = (stage: PledgeStage) => (stage === "paid" ? PLEDGE_STAGE_LABELS.payment_pending : PLEDGE_STAGE_LABELS[stage]);

export function PledgeStageBadge({ stage, className }: { stage: PledgeStage; className?: string }) {
  const tone =
    stage === "cancelled"
      ? "bg-zinc-500/14 text-zinc-700 dark:text-zinc-300"
      : stage === "committed"
        ? "bg-sky-500/14 text-sky-800 dark:text-sky-300"
        : "bg-amber-500/14 text-amber-800 dark:text-amber-300";
  return <span className={cn("inline-flex rounded-full px-2.5 py-1 text-xs font-medium", tone, className)}>{pledgeStageLabel(stage)}</span>;
}

export const NO_MONEY_MOVES =
  "A pledge is a commitment, not a payment. BillSwipe doesn't process payments yet, so no money moves and you won't be charged.";

/** Ready-to-pay / cancel buttons for the signed-in donor's own pledge. */
export function PledgeStageActions({
  pledge,
  onChanged,
  size = "sm",
  className,
}: {
  pledge: MyPledge;
  onChanged: (stage: "payment_pending" | "cancelled") => void;
  size?: "sm" | "default";
  className?: string;
}) {
  const [busy, setBusy] = React.useState<null | "payment_pending" | "cancelled">(null);
  const [confirmCancel, setConfirmCancel] = React.useState(false);

  const move = async (stage: "payment_pending" | "cancelled") => {
    if (busy) return;
    setBusy(stage);
    const res = await setPledgeStageAction(pledge.id, stage);
    setBusy(null);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(
      stage === "payment_pending" ? "Marked as ready to pay — payment pending" : "Pledge cancelled",
      { description: stage === "payment_pending" ? "BillSwipe doesn't process payments yet, so nothing has been charged." : undefined },
    );
    onChanged(stage);
  };

  if (pledge.stage !== "committed" && pledge.stage !== "payment_pending") return null;
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {pledge.stage === "committed" && (
        <Button size={size} onClick={() => void move("payment_pending")} disabled={!!busy}>
          {busy === "payment_pending" ? <Loader2 className="animate-spin" /> : <Clock />} Ready to pay (payment pending)
        </Button>
      )}
      <Button size={size} variant="outline" onClick={() => setConfirmCancel(true)} disabled={!!busy}>
        {busy === "cancelled" ? <Loader2 className="animate-spin" /> : <X />} Cancel pledge
      </Button>
      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancel this pledge?"
        description="Your pledge will be marked as cancelled and no longer count towards this request. You can make a new pledge later while the request is open."
        confirmLabel="Cancel pledge"
        destructive
        onConfirm={() => void move("cancelled")}
      />
    </div>
  );
}

/** Summary of the donor's own pledge on a request page. */
export function MyPledgePanel({
  pledge,
  currency,
  onChanged,
}: {
  pledge: MyPledge;
  currency: CurrencyCode;
  onChanged: (stage: "payment_pending" | "cancelled") => void;
}) {
  return (
    <div className="grid gap-3 rounded-2xl border bg-muted/40 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-medium">
          <Handshake className="size-4 text-primary" /> Your pledge
        </p>
        <PledgeStageBadge stage={pledge.stage} />
      </div>
      <p className="text-muted-foreground">
        <span className="font-semibold text-foreground">{pledgeMoney(pledge.amount, currency)}</span> pledged on {formatDate(pledge.createdAt)}.
        {pledge.stage === "payment_pending" && " You're ready to pay once BillSwipe supports payments — nothing has been charged."}
        {pledge.stage === "cancelled" && " This pledge was cancelled."}
      </p>
      <PledgeStageActions pledge={pledge} onChanged={onChanged} />
    </div>
  );
}

export function PledgeDialog({
  request,
  open,
  onOpenChange,
  onPledged,
}: {
  request: BillRequest;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onPledged?: () => void;
}) {
  const presets = PRESET_AMOUNTS[request.currency].filter((p) => p <= request.amount);
  const defaultAmount = presets[1] ?? presets[0] ?? request.amount;
  const [done, setDone] = React.useState<{ amount: number } | null>(null);

  const schema = React.useMemo(
    () =>
      z.object({
        amount: z
          .number({ message: "Enter an amount" })
          .positive("Amount must be greater than zero")
          .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "Use at most 2 decimal places")
          .refine((v) => v <= request.amount, `A pledge can't be more than the bill amount (${pledgeMoney(request.amount, request.currency)})`),
        message: z.string().trim().max(280, "Keep your message under 280 characters").optional(),
        acknowledge: z.literal(true, { message: "Please confirm you understand a pledge isn't a payment" }),
      }),
    [request.amount, request.currency],
  );
  type Values = z.infer<typeof schema>;

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { amount: defaultAmount, message: "", acknowledge: undefined as unknown as true },
  });
  const amount = form.watch("amount");

  React.useEffect(() => {
    if (open) {
      setDone(null);
      form.reset({ amount: defaultAmount, message: "", acknowledge: undefined as unknown as true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const onSubmit = async (values: Values) => {
    const res = await pledgeAction({ requestId: request.id, amount: values.amount, message: values.message || undefined });
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setDone({ amount: values.amount });
    onPledged?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        {done ? (
          <div className="grid justify-items-center gap-4 py-2 text-center">
            <span className="grid size-16 place-items-center rounded-full bg-primary/12 text-primary">
              <CheckCircle2 className="size-8" />
            </span>
            <DialogHeader className="pr-0">
              <DialogTitle>Pledge recorded</DialogTitle>
              <DialogDescription>
                You pledged {pledgeMoney(done.amount, request.currency)} towards {request.name}&apos;s request.{" "}
                <strong className="text-foreground">No payment was taken and no money moved.</strong> You can mark it as ready to pay or cancel it
                from this page or your donor dashboard.
              </DialogDescription>
            </DialogHeader>
            <div className="flex w-full flex-col gap-2 sm:flex-row">
              <Button variant="outline" className="flex-1" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button asChild className="flex-1">
                <Link href="/dashboard/donor">View dashboard</Link>
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-5" noValidate>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Handshake className="size-5 text-primary" /> Pledge support
              </DialogTitle>
              <DialogDescription>
                Bill amount: <strong className="text-foreground">{pledgeMoney(request.amount, request.currency)}</strong>
                {request.amountRaised > 0 && <> · {pledgeMoney(request.amountRaised, request.currency)} pledged so far</>}
              </DialogDescription>
            </DialogHeader>

            <div className="flex items-start gap-2.5 rounded-2xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs leading-relaxed text-sky-900 dark:text-sky-200">
              <Info className="mt-0.5 size-4 shrink-0" />
              <p>
                <strong>A pledge is a commitment, not a payment.</strong> BillSwipe doesn&apos;t process payments yet, so no money moves, you
                won&apos;t be charged, and the requester doesn&apos;t receive any money through BillSwipe. They see the pledged total, not who
                pledged.
              </p>
            </div>

            <fieldset className="grid gap-2">
              <legend className="mb-2 text-sm font-medium">Amount ({request.currency})</legend>
              {presets.length > 0 && (
                <div className="grid grid-cols-4 gap-2">
                  {presets.map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={amount === p}
                      onClick={() => form.setValue("amount", p, { shouldValidate: true })}
                      className={cn(
                        "h-11 rounded-xl border text-sm font-medium tabular-nums transition outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                        amount === p ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                      )}
                    >
                      {formatCurrency(p, request.currency, { compact: p >= 1000 })}
                    </button>
                  ))}
                </div>
              )}
              <Label htmlFor="pledge-amount" className="sr-only">
                Custom amount
              </Label>
              <Input
                id="pledge-amount"
                type="number"
                inputMode="decimal"
                min={0.01}
                max={request.amount}
                step="0.01"
                placeholder="Custom amount"
                aria-invalid={!!form.formState.errors.amount}
                {...form.register("amount", { valueAsNumber: true })}
              />
              <FieldError message={form.formState.errors.amount?.message} />
            </fieldset>

            <div className="grid gap-2">
              <Label htmlFor="pledge-msg">Message of support (optional)</Label>
              <Textarea id="pledge-msg" className="min-h-20" placeholder="Wishing you all the best…" {...form.register("message")} />
              <FieldError message={form.formState.errors.message?.message} />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-muted-foreground">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" {...form.register("acknowledge")} />
              I understand a pledge is a commitment, not a payment. No money is charged or sent through BillSwipe.
            </label>
            <FieldError message={form.formState.errors.acknowledge?.message} />

            <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? <Loader2 className="animate-spin" /> : <Handshake />}
              Pledge support
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
