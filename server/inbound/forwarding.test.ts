// Run with `npm test`. Made-up addresses only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalAddress, checkAutoForward, forwardingAccount, gmailConfirmation } from "./forwarding.js";
import type { ReceivedEmail } from "./resend.js";

const senders = new Map([
  [canonicalAddress("sam.lee@gmail.com"), "sam"],
  [canonicalAddress("you@example.test"), "you"],
]);
const pass = { spf: "pass", dkim: "pass", dmarc: "pass" } as const;
const email = (over: Partial<ReceivedEmail>): ReceivedEmail => ({
  id: "e1", from: "Booking.com <noreply@booking.com>", to: ["trips@in.example.test"], subject: "Your booking is confirmed",
  created_at: "2026-12-01T00:00:00Z", html: null, text: "Thanks", headers: {}, authentication: pass, attachments: [], ...over,
});

test("reads the forwarding account from a Gmail envelope", () => {
  assert.equal(forwardingAccount("<sam.lee+caf_=trips=in.example.test@gmail.com>"), "sam.lee@gmail.com");
  assert.equal(forwardingAccount("you+caf_=trips=in.example.test@example.test"), "you@example.test");
  assert.equal(forwardingAccount("<bounce-123@booking.com>"), null);
  assert.equal(forwardingAccount(null), null);
});

test("accepts a Gmail auto-forward from a known account", () => {
  const r = checkAutoForward(email({ headers: { "Return-Path": "<samlee+caf_=trips=in.example.test@gmail.com>" } }), senders);
  assert.deepEqual(r, { ok: true, user: "sam", account: "samlee@gmail.com" });
});

test("accepts a Workspace auto-forward, header casing doesn't matter", () => {
  const r = checkAutoForward(email({ headers: { "return-path": "<you+caf_=trips=in.example.test@example.test>" } }), senders);
  assert.equal(r.ok && r.user, "you");
});

test("rejects forwards from strangers", () => {
  const r = checkAutoForward(email({ headers: { "Return-Path": "<mallory+caf_=trips=in.example.test@gmail.com>" } }), senders);
  assert.deepEqual(r, { ok: false, reason: "unknown_forwarder" });
});

test("rejects a forged envelope (SPF fails) or a forged original (DKIM and DMARC fail)", () => {
  const headers = { "Return-Path": "<sam.lee+caf_=trips=in.example.test@gmail.com>" };
  assert.deepEqual(checkAutoForward(email({ headers, authentication: { ...pass, spf: "fail" } }), senders), { ok: false, reason: "failed_auth" });
  assert.deepEqual(checkAutoForward(email({ headers, authentication: { spf: "pass", dkim: "fail", dmarc: "fail" } }), senders), { ok: false, reason: "failed_auth" });
  assert.deepEqual(checkAutoForward(email({ headers, authentication: null }), senders), { ok: false, reason: "failed_auth" });
});

test("ordinary mail isn't a forward", () => {
  assert.deepEqual(checkAutoForward(email({ headers: { "Return-Path": "<bounces@booking.com>" } }), senders), { ok: false, reason: "not_a_forward" });
});

test("surfaces Gmail's forwarding confirmation code for a known account", () => {
  const c = gmailConfirmation(email({
    from: "Gmail Team <forwarding-noreply@google.com>",
    subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from sam.lee@gmail.com",
  }), senders);
  assert.deepEqual(c, { code: "123456789", link: null, user: "sam", account: "sam.lee@gmail.com" });
  const withLink = gmailConfirmation(email({
    from: "forwarding-noreply@google.com",
    subject: "Gmail Forwarding Confirmation - Receive Mail from sam.lee@gmail.com",
    text: "To allow sam.lee@gmail.com to forward, click:\nhttps://mail-settings.google.com/mail/vf-%5Babc%5D-xyz\n",
  }), senders);
  assert.equal(withLink?.link, "https://mail-settings.google.com/mail/vf-%5Babc%5D-xyz");
  assert.equal(withLink?.code, null);
});

test("ignores confirmations for strangers or failing DKIM", () => {
  const base = { from: "forwarding-noreply@google.com", subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from mallory@gmail.com" };
  assert.equal(gmailConfirmation(email(base), senders), null);
  assert.equal(gmailConfirmation(email({ ...base, subject: base.subject.replace("mallory", "sam.lee"), authentication: { spf: "pass", dkim: "fail", dmarc: "fail" } }), senders), null);
});
