"use client";

import * as React from "react";
import { EyeOff, ExternalLink, FileText, Info, Lightbulb, Lock, ShieldAlert, ShieldCheck, Trash2, UploadCloud, UserCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox, Label } from "@/components/ui/primitives";
import { FieldError } from "@/components/ui/basic";
import { ACCEPTED_DOC_TYPES, MAX_DOC_MB } from "./schema";
import { docKindLabel, formatBytes, type DocumentMeta, type SelectedDocument } from "./document-step";
import { MAX_LIVE_DOCS, liveFileProblem } from "./live-upload";

/**
 * Document picker for real accounts. Files are previewed locally and uploaded to private
 * storage only when the request is submitted. Up to five PDF/PNG/JPEG/WebP files, 10 MB each.
 * Object URLs are revoked on remove here, and on unmount by the wizard (which owns `docs`).
 */
export function LiveDocumentStep({
  docs,
  onChange,
  acknowledged,
  onAcknowledge,
  error,
  rememberedDoc,
}: {
  docs: SelectedDocument[];
  onChange: (d: SelectedDocument[]) => void;
  acknowledged: boolean;
  onAcknowledge: (v: boolean) => void;
  error?: string;
  rememberedDoc?: DocumentMeta;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [localError, setLocalError] = React.useState<string>();
  const [dragOver, setDragOver] = React.useState(false);
  const full = docs.length >= MAX_LIVE_DOCS;

  const accept = (files: FileList | null | undefined) => {
    setLocalError(undefined);
    if (!files?.length) return;
    const problems: string[] = [];
    const added: SelectedDocument[] = [];
    for (const file of Array.from(files)) {
      if (docs.length + added.length >= MAX_LIVE_DOCS) {
        problems.push(`You can add up to ${MAX_LIVE_DOCS} files. Some files weren't added.`);
        break;
      }
      const problem = liveFileProblem(file);
      if (problem) {
        problems.push(problem);
        continue;
      }
      if (docs.some((d) => d.file.name === file.name && d.file.size === file.size)) continue;
      added.push({ file, url: URL.createObjectURL(file) });
    }
    if (added.length) onChange([...docs, ...added]);
    if (problems.length) setLocalError(problems.join(" "));
    if (inputRef.current) inputRef.current.value = "";
  };

  const remove = (i: number) => {
    const d = docs[i];
    if (d) URL.revokeObjectURL(d.url);
    onChange(docs.filter((_, j) => j !== i));
    setLocalError(undefined);
  };

  const message = localError ?? error;

  return (
    <div className="grid gap-5">
      <section aria-labelledby="doc-privacy-title" className="grid gap-3 rounded-2xl border border-primary/25 bg-primary/6 p-4 text-sm sm:p-5">
        <h3 id="doc-privacy-title" className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="size-4 shrink-0 text-primary" /> What happens to your documents
        </h3>
        <ul className="grid gap-2.5 text-[13px] leading-relaxed">
          <li className="flex gap-2.5">
            <UploadCloud className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <span>
              <strong className="font-medium">They&apos;re uploaded only when you submit.</strong> Until then the preview stays in this browser.
            </span>
          </li>
          <li className="flex gap-2.5">
            <Lock className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <span>
              <strong className="font-medium">They&apos;re stored privately.</strong> Only you and BillSwipe moderators can open them, through
              short-lived links.
            </span>
          </li>
          <li className="flex gap-2.5">
            <UserCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <span>
              <strong className="font-medium">Moderators use them to check the bill</strong> before your request appears to donors.
            </span>
          </li>
          <li className="flex gap-2.5">
            <EyeOff className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <span>
              <strong className="font-medium">They&apos;re never shown on public pages</strong>, swipe cards or to donors.
            </span>
          </li>
        </ul>
      </section>

      <div role="note" className="grid gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 text-sm text-amber-950 dark:text-amber-100">
        <p className="flex items-center gap-2 font-semibold">
          <ShieldAlert className="size-4 shrink-0" /> Please read before choosing files
        </p>
        <p className="flex gap-2 rounded-xl bg-amber-500/10 p-3 text-[13px] leading-relaxed">
          <Lightbulb className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <strong className="font-medium">Tip:</strong> cover account and customer numbers, barcodes and QR codes. Keep the provider, amount and due
            date visible so a moderator can check them.
          </span>
        </p>
        <label htmlFor="doc-ack" className="flex items-start gap-2.5 pt-1 font-medium">
          <Checkbox id="doc-ack" checked={acknowledged} onCheckedChange={(v) => onAcknowledge(v === true)} />
          <span>I understand. I&apos;ll only upload my own bill, with numbers I don&apos;t want to share covered.</span>
        </label>
      </div>

      {rememberedDoc && docs.length === 0 && (
        <p className="flex gap-2 rounded-2xl bg-muted/60 p-3 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">
            Your draft remembers <strong className="font-medium text-foreground">{rememberedDoc.name}</strong> ({formatBytes(rememberedDoc.size)}).
            Files aren&apos;t kept in drafts, so please select it again.
          </span>
        </p>
      )}

      <Label htmlFor="bill-doc" className="sr-only">
        Bill documents
      </Label>
      <input
        ref={inputRef}
        id="bill-doc"
        type="file"
        multiple
        accept={ACCEPTED_DOC_TYPES.join(",")}
        className="sr-only"
        tabIndex={-1}
        disabled={!acknowledged || full}
        aria-describedby={message ? "bill-doc-error" : undefined}
        onChange={(e) => accept(e.target.files)}
      />

      {docs.length > 0 && (
        <ul className="grid gap-2.5" aria-label="Selected documents">
          {docs.map((d, i) => {
            const isPdf = d.file.type === "application/pdf";
            return (
              <li key={d.url} className="flex min-w-0 items-center gap-3 rounded-2xl border bg-card p-3">
                {isPdf ? (
                  <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <FileText className="size-5" />
                  </span>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={d.url} alt="" className="size-12 shrink-0 rounded-xl border object-cover" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={d.file.name}>
                    {d.file.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {docKindLabel(d.file.type)} · {formatBytes(d.file.size)}
                  </p>
                  <a
                    href={d.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
                  >
                    <ExternalLink className="size-3" /> Preview<span className="sr-only"> {d.file.name} in a new tab</span>
                  </a>
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => remove(i)} aria-label={`Remove ${d.file.name}`}>
                  <Trash2 /> Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (acknowledged && !full) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!acknowledged) setLocalError("Tick the acknowledgement above before choosing files.");
          else accept(e.dataTransfer.files);
        }}
        className={cn(
          "grid place-items-center gap-3 rounded-3xl border-2 border-dashed p-6 text-center transition sm:p-8",
          acknowledged && !full ? "bg-card" : "opacity-60",
          dragOver && "border-primary bg-primary/5",
          message && "border-destructive/50",
        )}
      >
        <span className="grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary">
          <UploadCloud className="size-6" />
        </span>
        <div>
          <p className="font-medium">{docs.length ? "Add another file" : "Drag files here, or choose them"}</p>
          <p className="text-xs text-muted-foreground">
            PDF, PNG, JPEG or WebP · up to {MAX_DOC_MB} MB each · {docs.length}/{MAX_LIVE_DOCS} files
          </p>
        </div>
        <Button
          id="bill-doc-choose"
          type="button"
          variant="outline"
          disabled={!acknowledged || full}
          aria-describedby={message ? "bill-doc-error" : undefined}
          onClick={() => inputRef.current?.click()}
        >
          {docs.length ? "Add file" : "Choose files"}
        </Button>
        {!acknowledged && <p className="text-xs text-muted-foreground">Confirm the notice above to enable file selection.</p>}
        <p className="text-xs text-muted-foreground">At least one bill document is required.</p>
      </div>
      <FieldError message={message} id="bill-doc-error" />
    </div>
  );
}
