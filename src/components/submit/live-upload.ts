"use client";

import { createClient } from "@/lib/supabase/client";
import { attachDocumentAction } from "@/lib/live/actions/requests";
import type { DocumentMeta as LiveDocumentMeta } from "@/lib/live/types";
import { ACCEPTED_DOC_TYPES, MAX_DOC_MB } from "./schema";

/*
 * Real accounts only: uploads one bill document from the browser to the private
 * "bill-documents" bucket, then asks the server to verify and record it.
 * Storage RLS only allows {uid}/{requestId}/… for the owner's own request.
 */

export const MAX_LIVE_DOCS = 5;

const EXT_FOR_TYPE: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};
const ALLOWED_EXT = ["pdf", "png", "jpg", "jpeg", "webp"];

/** A storage-safe file name: [A-Za-z0-9._-] only, at most 100 characters, with an allowed extension. */
export function safeStorageName(file: File) {
  const dot = file.name.lastIndexOf(".");
  const rawExt = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  const ext = ALLOWED_EXT.includes(rawExt) ? rawExt : (EXT_FOR_TYPE[file.type] ?? "pdf");
  const base = (dot > 0 ? file.name.slice(0, dot) : file.name)
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 100 - ext.length - 1) || "document";
  return `${base}.${ext}`;
}

/** Browser-side checks before uploading (the server re-checks the real file type). */
export function liveFileProblem(file: File) {
  if (!ACCEPTED_DOC_TYPES.includes(file.type)) return `“${file.name}” isn't a PDF, PNG, JPEG or WebP file.`;
  if (file.size === 0) return `“${file.name}” is empty. Choose another file.`;
  if (file.size > MAX_DOC_MB * 1024 * 1024) return `“${file.name}” is over the ${MAX_DOC_MB} MB limit.`;
  return null;
}

export type UploadResult = { ok: true; document: LiveDocumentMeta } | { ok: false; error: string };

export async function uploadBillDocument(userId: string, requestId: string, file: File): Promise<UploadResult> {
  const problem = liveFileProblem(file);
  if (problem) return { ok: false, error: problem };
  const path = `${userId}/${requestId}/${Date.now()}-${safeStorageName(file)}`;
  try {
    const { error } = await createClient().storage.from("bill-documents").upload(path, file, { contentType: file.type, upsert: false });
    if (error) return { ok: false, error: `We couldn't upload “${file.name}”. Check your connection and try again.` };
  } catch {
    return { ok: false, error: `We couldn't upload “${file.name}”. Check your connection and try again.` };
  }
  const res = await attachDocumentAction({ requestId, path, fileName: file.name });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, document: res.document };
}
