import "server-only";
import { createServiceClient } from "@/lib/supabase/service";

/*
 * Notification email dispatcher.
 *
 * The database queues emails in public.email_outbox (one row per idempotency key). This module
 * claims due rows atomically (claim_email_jobs, FOR UPDATE SKIP LOCKED), sends them through
 * Resend's HTTP API, and records the outcome (complete_email_job): sent, retry with backoff,
 * or failed. It runs only on the server:
 *   - right after user actions (via next/server `after`), and
 *   - from /api/notifications/dispatch (cron or manual), protected by CRON_SECRET.
 *
 * Secrets (server-only environment variables, never NEXT_PUBLIC_):
 *   SUPABASE_SECRET_KEY  service-role key, to claim jobs and read recipient addresses
 *   RESEND_API_KEY       email provider key
 *   EMAIL_FROM           e.g. "BillSwipe <no-reply@yourdomain.com>" (a verified Resend domain)
 * Without them, nothing is claimed and jobs wait in the outbox (expiring after 3 days).
 */

interface EmailJob {
  id: string;
  user_id: string;
  email: string | null;
  display_name: string;
  kind: string;
  subject: string;
  body: string;
  href: string | null;
  attempts: number;
  idempotency_key: string;
}

export interface DispatchSummary {
  configured: boolean;
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
}

export function isEmailConfigured() {
  return Boolean(process.env.SUPABASE_SECRET_KEY && process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

function siteUrl() {
  const raw = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";
  return raw.replace(/\/+$/, "");
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Branded, email-client-safe HTML matching the auth email templates. */
export function renderEmail(job: Pick<EmailJob, "display_name" | "subject" | "body" | "href">) {
  const link = `${siteUrl()}${job.href && job.href.startsWith("/") ? job.href : "/notifications"}`;
  const settings = `${siteUrl()}/profile`;
  const name = escapeHtml(job.display_name || "there");
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="color-scheme" content="light only"><title>${escapeHtml(job.subject)}</title></head>
<body style="margin:0;padding:0;background-color:#f3f5f8;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3f5f8;"><tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e3e8ee;border-radius:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172033;">
<tr><td bgcolor="#101827" style="background-color:#101827;border-radius:15px 15px 0 0;padding:22px 28px;color:#ffffff;font-size:20px;font-weight:700;">BillSwipe</td></tr>
<tr><td style="padding:28px;">
<p style="margin:0 0 6px;color:#64748b;font-size:14px;">Hi ${name},</p>
<h1 style="margin:0 0 12px;font-size:21px;line-height:28px;color:#172033;">${escapeHtml(job.subject)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:24px;color:#475569;">${escapeHtml(job.body)}</p>
<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td bgcolor="#16c784" style="background-color:#16c784;border-radius:10px;">
<a href="${escapeHtml(link)}" target="_blank" style="display:inline-block;padding:13px 26px;color:#071b13;font-size:15px;font-weight:700;text-decoration:none;">Open BillSwipe</a>
</td></tr></table>
</td></tr>
<tr><td bgcolor="#f8fafc" style="background-color:#f8fafc;border-top:1px solid #edf0f4;border-radius:0 0 15px 15px;padding:18px 28px;color:#94a3b8;font-size:11px;line-height:17px;">
BillSwipe never asks for passwords or payment details by email. Pledges on BillSwipe are not payments.<br>
<a href="${escapeHtml(settings)}" style="color:#64748b;">Turn off notification emails</a>
</td></tr></table></td></tr></table></body></html>`;
  const text = `Hi ${job.display_name || "there"},\n\n${job.subject}\n\n${job.body}\n\nOpen BillSwipe: ${link}\n\nTurn off notification emails: ${settings}`;
  return { html, text };
}

type SendOutcome = { ok: true; id: string | null } | { ok: false; error: string; permanent: boolean };

async function sendWithResend(job: EmailJob): Promise<SendOutcome> {
  if (!job.email) return { ok: false, error: "No email address on file", permanent: true };
  const { html, text } = renderEmail(job);
  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        // Provider-side de-duplication on top of the outbox's own idempotency key.
        "Idempotency-Key": job.idempotency_key.slice(0, 256),
      },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [job.email], subject: job.subject, html, text }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, error: "Network error or timeout reaching the email provider", permanent: false };
  }
  if (res.ok) {
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: true, id: data.id ?? null };
  }
  // 429 and 5xx are temporary; other 4xx (bad address, unverified domain) won't fix themselves.
  const permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
  return { ok: false, error: `Email provider returned HTTP ${res.status}`, permanent };
}

/** Claims and sends due emails. Never throws for delivery problems; they're recorded per job. */
export async function dispatchPendingEmails({ limit = 20 }: { limit?: number } = {}): Promise<DispatchSummary> {
  const summary: DispatchSummary = { configured: isEmailConfigured(), claimed: 0, sent: 0, retrying: 0, failed: 0 };
  if (!summary.configured) return summary;
  const service = createServiceClient();
  if (!service) return { ...summary, configured: false };

  const { data, error } = await service.rpc("claim_email_jobs", { p_limit: limit });
  if (error || !data) return summary;
  const jobs = data as EmailJob[];
  summary.claimed = jobs.length;

  for (const job of jobs) {
    const outcome = await sendWithResend(job);
    if (outcome.ok) {
      summary.sent++;
      await service.rpc("complete_email_job", { p_id: job.id, p_success: true, p_provider_message_id: outcome.id });
    } else {
      if (outcome.permanent) summary.failed++;
      else summary.retrying++;
      await service.rpc("complete_email_job", {
        p_id: job.id,
        p_success: false,
        p_error: outcome.error,
        p_permanent: outcome.permanent,
      });
    }
  }
  return summary;
}
