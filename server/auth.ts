import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, lt, sql } from "drizzle-orm";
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
const FAILURE_WINDOW_MIN = 15;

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

export type SessionUser = { id: string; email: string; name: string; color: string };

export async function login(c: Context, emailRaw: string, password: string) {
  const email = emailRaw.trim().toLowerCase();
  const since = new Date(Date.now() - FAILURE_WINDOW_MIN * 60000);
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.loginFailures)
    .where(and(eq(schema.loginFailures.email, email), gt(schema.loginFailures.at, since)));
  if (count >= MAX_FAILURES) return { ok: false as const, status: 429 as const };

  const user = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
  const valid = user ? await verifyPassword(password, user.passwordHash) : false;
  if (!user || !valid) {
    await db.insert(schema.loginFailures).values({ email });
    return { ok: false as const, status: 401 as const };
  }

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000);
  await db.insert(schema.sessions).values({ id: sha256(token), userId: user.id, expiresAt });
  // Opportunistic cleanup; there are only two of us so this stays tiny.
  await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()));
  await db.delete(schema.loginFailures).where(lt(schema.loginFailures.at, since));

  setSessionCookie(c, token, expiresAt);
  return { ok: true as const, user: toSessionUser(user) };
}

function setSessionCookie(c: Context, token: string, expiresAt: Date) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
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
