// Resend Inbound: webhook signature check and the Receiving API.
// Docs: resend.com/docs/dashboard/receiving and /docs/api-reference/emails/retrieve-received-email
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SEC = 5 * 60;

/**
 * Resend signs webhooks with Svix: HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`,
 * keyed with the base64 part of the `whsec_…` secret. The signature header holds
 * one or more space-separated `v1,<base64>` entries (several during secret rotation).
 */
export function verifyWebhook(
  rawBody: string,
  headers: { id?: string; timestamp?: string; signature?: string },
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > TOLERANCE_SEC) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest();
  return signature.split(" ").some((entry) => {
    const [version, sig] = entry.split(",");
    if (version !== "v1" || !sig) return false;
    const got = Buffer.from(sig, "base64");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** The `data` of an `email.received` event. It carries metadata only, never the body. */
export type ReceivedEvent = {
  email_id: string;
  created_at: string;
  from: string;
  to: string[];
  subject: string | null;
  attachments?: { id: string; filename: string | null; content_type: string }[];
};

type AuthResult = "pass" | "fail" | "gray" | "processing_failed" | "unknown";

export type ReceivedEmail = {
  id: string;
  from: string;
  to: string[];
  subject: string | null;
  created_at: string;
  html: string | null;
  text: string | null;
  headers: Record<string, string> | null;
  authentication: { spf: AuthResult; dkim: AuthResult; dmarc: AuthResult } | null;
  attachments: {
    id: string;
    filename: string | null;
    content_type: string;
    content_disposition: string | null;
    size: number | null;
  }[];
};

export type ReceivedAttachment = ReceivedEmail["attachments"][number] & { download_url: string; expires_at: string };

const apiBase = () => process.env.RESEND_API_BASE || "https://api.resend.com";

async function resendGet<T>(path: string): Promise<T> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  const res = await fetch(`${apiBase()}${path}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`Resend ${path} failed: ${res.status} ${await res.text().catch(() => "")}`);
  return res.json() as Promise<T>;
}

export const getReceivedEmail = (id: string) =>
  resendGet<ReceivedEmail>(`/emails/receiving/${encodeURIComponent(id)}`);

/** Attachments with signed download URLs (valid for about an hour). */
export const listReceivedAttachments = (id: string) =>
  resendGet<{ data: ReceivedAttachment[] }>(`/emails/receiving/${encodeURIComponent(id)}/attachments`).then((r) => r.data);

/** "Mia <mia@example.com>" → "mia@example.com" */
export function bareAddress(from: string): string {
  const m = from.match(/<([^<>\s]+@[^<>\s]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}
