import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, lt, ne, sql } from "drizzle-orm";
import type { SessionInfo } from "../shared/auth.js";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Context } from "hono";
import { db, schema } from "./db.js";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const SESSION_COOKIE = "tp_session";
// Sliding sessions: each day you use the app pushes expiry out to 90 days
// again, so you only sign in again after 90 days without opening it.
const SESSION_DAYS = 90;
const RENEW_AFTER_MS = 86400000;
const MAX_FAILURES = 8;
// Per network address, across every email it tries.
const MAX_FAILURES_PER_IP = 20;
// Stop counting (and storing) once an address is clearly being flooded.
const MAX_STORED_FAILURES = 2000;
const FAILURE_WINDOW_MIN = 15;
export const MAX_PASSWORD_CHARS = 256;
// An account with Face ID gets data only this long after its last approval or request.
// The app locks itself sooner (2 minutes away) and tells the server when it does.
const UNLOCKED_MS = 15 * 60000;
// Adding or removing a passkey needs an approval this fresh.
const VERIFIED_MS = 5 * 60000;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltB64, keyB64] = stored.split("$");
  if (algo !== "scrypt" || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const actual = await scryptAsync(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(expected, actual);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Checked when the email is unknown, so a wrong email takes as long as a wrong password.
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= hashPassword(randomBytes(16).toString("hex")));

/** The caller's address. Vercel sets these headers itself, so a client can't forge them there. */
export function clientIp(c: Context): string | null {
  const ip = c.req.header("x-real-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0];
  return ip?.trim().slice(0, 64) || null;
}

export type SessionUser = { id: string; email: string; name: string; color: string };

/** Check an email and password, counting failures per email and per address. */
async function checkCredentials(c: Context, emailRaw: string, password: string) {
  const email = emailRaw.trim().toLowerCase().slice(0, 320);
  const ip = clientIp(c);
  const since = new Date(Date.now() - FAILURE_WINDOW_MIN * 60000);
  const [{ byEmail, byIp, total }] = await db
    .select({
      byEmail: sql<number>`count(*) filter (where ${schema.loginFailures.email} = ${email})::int`,
      byIp: sql<number>`count(*) filter (where ${schema.loginFailures.ip} = ${ip ?? ""})::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(schema.loginFailures)
    .where(gt(schema.loginFailures.at, since));
  if (byEmail >= MAX_FAILURES || byIp >= MAX_FAILURES_PER_IP) return { ok: false as const, status: 429 as const };

  const user = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
  const valid = await verifyPassword(password, user?.passwordHash ?? (await dummy())) && !!user;
  if (!user || !valid) {
    // Old rows go on every failure, so the table can't be grown without limit.
    await db.delete(schema.loginFailures).where(lt(schema.loginFailures.at, since));
    if (total < MAX_STORED_FAILURES) await db.insert(schema.loginFailures).values({ email, ip });
    return { ok: false as const, status: 401 as const };
  }
  await db.delete(schema.loginFailures).where(lt(schema.loginFailures.at, since));
  return { ok: true as const, user };
}

/** Ask a signed-in person for their password again before something that can't be undone. */
export async function confirmPassword(c: Context, user: SessionUser, password: string) {
  const res = await checkCredentials(c, user.email, password);
  return res.ok ? { ok: true as const } : res;
}

export async function login(c: Context, emailRaw: string, password: string) {
  const res = await checkCredentials(c, emailRaw, password);
  if (!res.ok) return res;
  const { user } = res;

  return { ok: true as const, session: await startSession(c, user, null) };
}

export const newChallenge = () => randomBytes(32).toString("base64url");

/** A new, unlocked session, after a correct password or a verified passkey. */
export async function startSession(c: Context, user: SessionUser, passkeyId: string | null): Promise<SessionInfo> {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_DAYS * 86400000);
  const challenge = newChallenge();
  const old = getCookie(c, SESSION_COOKIE);
  if (old) await db.delete(schema.sessions).where(eq(schema.sessions.id, sha256(old)));
  await db.insert(schema.sessions).values({
    id: sha256(token),
    userId: user.id,
    expiresAt,
    passkeyId,
    challenge,
    unlockedUntil: new Date(now + UNLOCKED_MS),
    verifiedAt: new Date(now),
  });
  // Opportunistic cleanup; there are only two of us so this stays tiny.
  await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()));
  setSessionCookie(c, token, expiresAt);
  return { user: toSessionUser(user), locked: false, passkeyIds: await passkeyIdsOf(user.id), challenge, fresh: true };
}

const passkeyIdsOf = async (userId: string) =>
  (await db.select({ id: schema.passkeys.id }).from(schema.passkeys).where(eq(schema.passkeys.userId, userId))).map((p) => p.id);

function setSessionCookie(c: Context, token: string, expiresAt: Date) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    // Always on Vercel; locally only when served over https.
    secure: !!process.env.VERCEL || new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function logout(c: Context) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await db.delete(schema.sessions).where(eq(schema.sessions.id, sha256(token)));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

/** Sign this person out on every other device (a lost phone, a shared computer). Returns how many sessions ended. */
export async function logoutOthers(c: Context, userId: string): Promise<number> {
  const token = getCookie(c, SESSION_COOKIE);
  const rows = await db
    .delete(schema.sessions)
    .where(and(eq(schema.sessions.userId, userId), token ? ne(schema.sessions.id, sha256(token)) : undefined))
    .returning({ id: schema.sessions.id });
  return rows.length;
}

function toSessionUser(u: SessionUser): SessionUser {
  return { id: u.id, email: u.email, name: u.name, color: u.color };
}

export type Session = {
  id: string;
  user: SessionUser;
  passkeyId: string | null;
  challenge: string | null;
  verifiedAt: Date | null;
  /** The account has Face ID and this device hasn't shown it lately */
  locked: boolean;
};

export async function currentSession(c: Context): Promise<Session | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const id = sha256(token);
  const [row] = await db
    .select({
      user: schema.users,
      session: schema.sessions,
      hasPasskey: sql<boolean>`exists (select 1 from ${schema.passkeys} where ${schema.passkeys.userId} = ${schema.users.id})`,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
    .where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, new Date())))
    .limit(1);
  if (!row) return null;
  const now = Date.now();
  const until = row.session.unlockedUntil?.getTime() ?? 0;
  const locked = row.hasPasskey && until < now;
  // At most once a day, extend the session and refresh the cookie.
  const fresh = now + SESSION_DAYS * 86400000;
  if (fresh - row.session.expiresAt.getTime() > RENEW_AFTER_MS) {
    const expiresAt = new Date(fresh);
    await db.update(schema.sessions).set({ expiresAt }).where(eq(schema.sessions.id, id));
    setSessionCookie(c, token, expiresAt);
  }
  // At most once a minute, note that the app is in use. The condition keeps a request that
  // was already under way from undoing a lock.
  if (row.hasPasskey && !locked && until - now < UNLOCKED_MS - 60000) {
    await db
      .update(schema.sessions)
      .set({ unlockedUntil: new Date(now + UNLOCKED_MS) })
      .where(and(eq(schema.sessions.id, id), gt(schema.sessions.unlockedUntil, new Date(now))));
  }
  const { passkeyId, challenge, verifiedAt } = row.session;
  return { id, user: toSessionUser(row.user), passkeyId, challenge, verifiedAt, locked };
}

export async function sessionInfo(s: Session): Promise<SessionInfo> {
  return { user: s.user, locked: s.locked, passkeyIds: await passkeyIdsOf(s.user.id), challenge: s.challenge ?? (await replaceChallenge(s)), fresh: isFresh(s) };
}

/** Swap the session's challenge for a new one. */
export async function replaceChallenge(s: Session): Promise<string> {
  const challenge = newChallenge();
  await db.update(schema.sessions).set({ challenge }).where(eq(schema.sessions.id, s.id));
  return challenge;
}

/** Use up the challenge a Face ID approval signed. False if it was already used. */
export async function spendChallenge(s: Session, patch: { passkeyId: string }): Promise<string | null> {
  if (!s.challenge) return null;
  const challenge = newChallenge();
  const now = Date.now();
  const done = await db
    .update(schema.sessions)
    .set({ ...patch, challenge, unlockedUntil: new Date(now + UNLOCKED_MS), verifiedAt: new Date(now) })
    .where(and(eq(schema.sessions.id, s.id), eq(schema.sessions.challenge, s.challenge)))
    .returning({ id: schema.sessions.id });
  return done.length ? challenge : null;
}

export async function lockSession(s: Session) {
  await db.update(schema.sessions).set({ unlockedUntil: null, verifiedAt: null }).where(eq(schema.sessions.id, s.id));
}

export type AppEnv = { Variables: { user: SessionUser; session: Session } };

/** Signed in, but possibly locked: only for what the lock screen itself needs. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = await currentSession(c);
  if (!session) return c.json({ error: "unauthorized" }, 401);
  c.set("session", session);
  c.set("user", session.user);
  await next();
});

/** Signed in and unlocked: everything else. */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const session = await currentSession(c);
  if (!session) return c.json({ error: "unauthorized" }, 401);
  if (session.locked) return c.json({ error: "locked" }, 423);
  c.set("session", session);
  c.set("user", session.user);
  await next();
});

const isFresh = (s: Session) => Date.now() - (s.verifiedAt?.getTime() ?? 0) < VERIFIED_MS;

/** For changes a thief holding an unlocked phone must not be able to make. */
export const requireFresh = createMiddleware<AppEnv>(async (c, next) => {
  if (!isFresh(c.get("session"))) return c.json({ error: "Confirm it's you first", confirm: true }, 403);
  await next();
});
