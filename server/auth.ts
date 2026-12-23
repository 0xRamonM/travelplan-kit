import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, lt, ne, sql } from "drizzle-orm";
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

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000);
  await db.insert(schema.sessions).values({ id: sha256(token), userId: user.id, expiresAt });
  // Opportunistic cleanup; there are only two of us so this stays tiny.
  await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()));

  setSessionCookie(c, token, expiresAt);
  return { ok: true as const, user: toSessionUser(user) };
}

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

function toSessionUser(u: typeof schema.users.$inferSelect): SessionUser {
  return { id: u.id, email: u.email, name: u.name, color: u.color };
}

export async function currentUser(c: Context): Promise<SessionUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const id = sha256(token);
  const rows = await db
    .select({ user: schema.users, expiresAt: schema.sessions.expiresAt })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
    .where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, new Date())))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  // At most once a day, extend the session and refresh the cookie.
  const fresh = Date.now() + SESSION_DAYS * 86400000;
  if (fresh - row.expiresAt.getTime() > RENEW_AFTER_MS) {
    const expiresAt = new Date(fresh);
    await db.update(schema.sessions).set({ expiresAt }).where(eq(schema.sessions.id, id));
    setSessionCookie(c, token, expiresAt);
  }
  return toSessionUser(row.user);
}

export type AppEnv = { Variables: { user: SessionUser } };

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  c.set("user", user);
  await next();
});
