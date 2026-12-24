// Face ID, Touch ID or fingerprint: signing in, unlocking the app, and managing passkeys.
// Signatures are checked by @simplewebauthn/server; the secret that encrypts data on the
// phone comes from the same approval but never reaches this file.
import { and, asc, eq, isNotNull, lt, ne, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { verifyAuthenticationResponse, verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import type { PasskeyInfo } from "../shared/auth.js";
import { lockSession, newChallenge, replaceChallenge, requireFresh, requireSession, sessionInfo, spendChallenge, startSession, type AppEnv } from "./auth.js";
import { db, schema } from "./db.js";

const { passkeys, loginChallenges, documentVault, documents, users } = schema;
const MAX_PASSKEYS = 10;
const MAX_LOGIN_CHALLENGES = 500;

/** Passkeys only work on the site they were made for; that is what stops look-alike sites. */
function site(c: Context) {
  const host = c.req.header("host") ?? "";
  const rpID = host.replace(/:\d+$/, "");
  const local = rpID === "localhost" || rpID === "127.0.0.1";
  return { expectedRPID: rpID, expectedOrigin: `${local ? "http" : "https"}://${host}` };
}

const field = z.string().min(1).max(8000).regex(/^[A-Za-z0-9_-]+$/);
const base = { id: field, rawId: field, type: z.literal("public-key"), clientExtensionResults: z.object({}).default({}) };
const approvalSchema = z.object({
  ...base,
  response: z.object({ clientDataJSON: field, authenticatorData: field, signature: field, userHandle: field.optional() }),
});
const registrationSchema = z.object({ ...base, response: z.object({ clientDataJSON: field, attestationObject: field }) });

const body = (c: Context) => c.req.json().catch(() => null);

/** The passkey that signed this challenge with the person verified, or null. */
async function checkApproval(c: Context, input: unknown, challenge: string | ((challenge: string) => Promise<boolean>)) {
  const r = approvalSchema.safeParse(input);
  if (!r.success) return null;
  const passkey = await db.query.passkeys.findFirst({ where: eq(passkeys.id, r.data.id) });
  if (!passkey) return null;
  try {
    const res = await verifyAuthenticationResponse({
      response: r.data as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      ...site(c),
      credential: { id: passkey.id, publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")), counter: passkey.counter },
      requireUserVerification: true,
    });
    if (!res.verified) return null;
    await db.update(passkeys).set({ counter: res.authenticationInfo.newCounter, lastUsedAt: new Date() }).where(eq(passkeys.id, passkey.id));
    return passkey;
  } catch (err) {
    console.warn("passkey refused:", err instanceof Error ? err.message.slice(0, 120) : "");
    return null;
  }
}

export const faceIdRoutes = new Hono<AppEnv>();

// ---- Signing in with Face ID (no session yet) ----

faceIdRoutes.post("/passkey/challenge", async (c) => {
  await db.delete(loginChallenges).where(lt(loginChallenges.expiresAt, new Date()));
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(loginChallenges);
  if (n >= MAX_LOGIN_CHALLENGES) return c.json({ error: "Too many attempts, try again in a few minutes" }, 429);
  const challenge = newChallenge();
  await db.insert(loginChallenges).values({ challenge, expiresAt: new Date(Date.now() + 5 * 60000) });
  return c.json({ challenge });
});

faceIdRoutes.post("/passkey/login", async (c) => {
  const passkey = await checkApproval(c, await body(c), async (challenge) => {
    const used = await db.delete(loginChallenges).where(eq(loginChallenges.challenge, challenge)).returning();
    return used.length > 0 && used[0].expiresAt > new Date();
  });
  if (!passkey) return c.json({ error: "That didn't work. Sign in with your password." }, 403);
  const user = await db.query.users.findFirst({ where: eq(users.id, passkey.userId) });
  return user ? c.json(await startSession(c, user, passkey.id)) : c.json({ error: "not found" }, 404);
});

// ---- The lock ----

faceIdRoutes.get("/me", requireSession, async (c) => c.json(await sessionInfo(c.get("session"))));

faceIdRoutes.post("/unlock", requireSession, async (c) => {
  const session = c.get("session");
  const passkey = session.challenge ? await checkApproval(c, await body(c), session.challenge) : null;
  const challenge = passkey?.userId === session.user.id ? await spendChallenge(session, { passkeyId: passkey.id }) : null;
  // 409: approve again, this time signing the new challenge.
  if (!challenge) return c.json({ error: "Try Face ID again", locked: session.locked, challenge: await replaceChallenge(session) }, 409);
  return c.json(await sessionInfo({ ...session, challenge, locked: false, verifiedAt: new Date() }));
});

faceIdRoutes.post("/lock", requireSession, async (c) => {
  await lockSession(c.get("session"));
  return c.json({ ok: true });
});

// ---- Managing passkeys (session unlocked) ----

export const passkeyRoutes = new Hono<AppEnv>();

passkeyRoutes.get("/", async (c) => {
  const rows = await db.query.passkeys.findMany({ where: eq(passkeys.userId, c.get("user").id), orderBy: asc(passkeys.createdAt) });
  return c.json(
    rows.map((p): PasskeyInfo => ({
      id: p.id,
      provider: p.provider,
      createdAt: p.createdAt.toISOString(),
      lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
      current: p.id === c.get("session").passkeyId,
      documents: Boolean(p.vaultKey),
    })),
  );
});

passkeyRoutes.post("/", requireFresh, async (c) => {
  const session = c.get("session");
  const r = registrationSchema.safeParse(await body(c));
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(passkeys).where(eq(passkeys.userId, session.user.id));
  if (n >= MAX_PASSKEYS) return c.json({ error: "Remove an old device first" }, 409);
  let info;
  try {
    if (!r.success || !session.challenge) throw new Error("incomplete");
    const res = await verifyRegistrationResponse({
      response: r.data as RegistrationResponseJSON,
      expectedChallenge: session.challenge,
      ...site(c),
      requireUserVerification: true,
    });
    if (!res.verified) throw new Error("not verified");
    info = res.registrationInfo;
  } catch (err) {
    console.warn("passkey registration refused:", err instanceof Error ? err.message.slice(0, 120) : "");
    return c.json({ error: "Couldn't set up Face ID. Try again.", challenge: await replaceChallenge(session) }, 409);
  }
  const made = await db
    .insert(passkeys)
    .values({
      id: info.credential.id,
      userId: session.user.id,
      publicKey: Buffer.from(info.credential.publicKey).toString("base64url"),
      counter: info.credential.counter,
      provider: info.aaguid,
      lastUsedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: passkeys.id });
  const challenge = made.length ? await spendChallenge(session, { passkeyId: info.credential.id }) : null;
  if (!challenge) return c.json({ error: "Couldn't set up Face ID. Try again.", challenge: await replaceChallenge(session) }, 409);
  return c.json(await sessionInfo({ ...session, challenge, locked: false, verifiedAt: new Date() }), 201);
});

// Also ends every session that unlocks with it.
passkeyRoutes.delete("/:id{[A-Za-z0-9_-]+}", requireFresh, async (c) => {
  const id = c.req.param("id");
  const res = await db.transaction(async (tx) => {
    await tx.select().from(documentVault).for("update");
    const target = await tx.query.passkeys.findFirst({ where: and(eq(passkeys.id, id), eq(passkeys.userId, c.get("user").id)) });
    if (!target) return 404;
    if (target.vaultKey) {
      const [{ others }] = await tx.select({ others: sql<number>`count(*)::int` }).from(passkeys).where(and(isNotNull(passkeys.vaultKey), ne(passkeys.id, id)));
      const [{ kept }] = await tx.select({ kept: sql<number>`count(*)::int` }).from(documents).where(eq(documents.ready, true));
      if (!others && kept) return 409;
      await tx.update(documentVault).set({ rotate: true });
    }
    await tx.delete(passkeys).where(eq(passkeys.id, id));
    return 200;
  });
  if (res === 404) return c.json({ error: "not found" }, 404);
  if (res === 409) return c.json({ error: "This is the only Face ID that can open your documents. Give someone else access, or delete the documents first." }, 409);
  return c.json({ ok: true });
});
