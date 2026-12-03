// Gmail / Google Workspace auto-forwarding.
//
// A filter that forwards booking emails keeps the original From (e.g. noreply@booking.com),
// so the sender check alone would drop them. Gmail rewrites the envelope sender to
// `<account>+caf_=<dest-local>=<dest-domain>@<account-domain>` and only lets an account
// send with its own address, so an SPF pass on that envelope proves the message left
// Google from that account. The original sender must still pass DKIM or DMARC, so a
// forged booking.com email can't sneak in through a forward either.
import type { ReceivedEmail } from "./resend.js";
import { bareAddress } from "./resend.js";

const GMAIL = new Set(["gmail.com", "googlemail.com"]);

/** Gmail ignores dots and case in the local part; everything else compares as lowercase. */
export function canonicalAddress(address: string): string {
  const [local, domain] = address.trim().toLowerCase().split("@");
  if (!local || !domain) return address.trim().toLowerCase();
  return GMAIL.has(domain) ? `${local.split("+")[0].replace(/\./g, "")}@gmail.com` : `${local}@${domain}`;
}

/** Case-insensitive header lookup (Resend's header casing isn't documented). */
export function header(headers: ReceivedEmail["headers"], name: string): string | null {
  if (!headers) return null;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === want) return v == null ? null : String(v);
  return null;
}

/** `sam+caf_=trips=in.example.com@gmail.com` → "sam@gmail.com"; null if not a Gmail forward envelope. */
export function forwardingAccount(returnPath: string | null): string | null {
  if (!returnPath) return null;
  const addr = bareAddress(returnPath).replace(/^<|>$/g, "");
  const m = addr.match(/^([^+@\s]+)\+caf_=[^@\s]*@([^@\s]+)$/);
  return m ? `${m[1]}@${m[2]}` : null;
}

const authPassed = (a: ReceivedEmail["authentication"]) => !!a && (a.dkim === "pass" || a.dmarc === "pass");

export type ForwardCheck<U> =
  | { ok: true; user: U; account: string }
  | { ok: false; reason: "not_a_forward" | "unknown_forwarder" | "failed_auth" };

/**
 * Is this an automatic forward from one of our users' Gmail or Workspace accounts?
 * `senders` maps canonical addresses (see `canonicalAddress`) to users.
 */
export function checkAutoForward<U>(email: ReceivedEmail, senders: Map<string, U>): ForwardCheck<U> {
  const account = forwardingAccount(header(email.headers, "return-path"));
  if (!account) return { ok: false, reason: "not_a_forward" };
  const user = senders.get(canonicalAddress(account));
  if (!user) return { ok: false, reason: "unknown_forwarder" };
  // SPF covers the envelope sender, i.e. it proves Google sent it for that account.
  if (email.authentication?.spf !== "pass" || !authPassed(email.authentication)) return { ok: false, reason: "failed_auth" };
  return { ok: true, user, account: account.toLowerCase() };
}

export const GMAIL_CONFIRM_SENDER = "forwarding-noreply@google.com";

/**
 * Gmail's "confirm this forwarding address" email, sent when someone adds the
 * inbound address in Gmail settings. Returns the code and which of our users
 * asked for it, or null. Only trusted when Google's DKIM checks out.
 */
export function gmailConfirmation<U>(
  email: ReceivedEmail,
  senders: Map<string, U>,
): { code: string | null; link: string | null; user: U; account: string } | null {
  if (bareAddress(email.from) !== GMAIL_CONFIRM_SENDER || !authPassed(email.authentication)) return null;
  const haystack = `${email.subject ?? ""}\n${email.text ?? ""}`;
  for (const addr of haystack.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []) {
    const user = senders.get(canonicalAddress(addr));
    if (user) {
      const code = email.subject?.match(/#(\d{6,})/)?.[1] ?? email.text?.match(/code:\s*(\d{6,})/i)?.[1] ?? null;
      const link = `${email.text ?? ""} ${email.html ?? ""}`.match(/https:\/\/mail(?:-settings)?\.google\.com\/mail\/[^\s"'<>]+/)?.[0]?.replace(/&amp;/g, "&") ?? null;
      return { code, link, user, account: addr.toLowerCase() };
    }
  }
  return null;
}
