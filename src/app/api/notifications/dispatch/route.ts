import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { dispatchPendingEmails } from "@/lib/email/dispatch";

/**
 * Sends queued notification emails (retries included).
 * Called by Vercel Cron (GET with `Authorization: Bearer <CRON_SECRET>`) or manually.
 * Returns counts only — never addresses or message content.
 */
export const dynamic = "force-dynamic";

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const header = request.headers.get("authorization") ?? "";
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function handle(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const summary = await dispatchPendingEmails({ limit: 50 });
  return NextResponse.json(summary);
}

export const GET = handle;
export const POST = handle;
