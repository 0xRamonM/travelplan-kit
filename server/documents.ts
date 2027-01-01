// Encrypted documents. Phones encrypt names and files before sending them, so this file
// only stores and returns sealed bytes; it holds no key and can't open anything.
//
//   file and details --> that document's key --> the vault key --> each person's public key
//
// The matching private keys are sealed by each person's Face ID. A new person or device
// asks for access, and someone who already has it approves, on their phone, by encrypting
// the vault key to the newcomer's public key.
//
// Anything that adds, edits, deletes, approves or re-keys also needs a proof that the
// caller has the vault key. An unlocked session alone can't read a document or damage one.
import { createHash, timingSafeEqual } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { confirmPassword, MAX_PASSWORD_CHARS, type AppEnv } from "./auth.js";
import { db, schema } from "./db.js";
import { pushToUser } from "./notify/push.js";
import { waitUntil } from "@vercel/functions";
import {
  MAX_DOCUMENTS,
  MAX_FILE_BYTES,
  MAX_VAULT_BYTES,
  PART_BYTES,
  PROOF_HEADER,
  SEAL_OVERHEAD,
  partCount,
  type DocMember,
  type DocumentsResponse,
  type SealedDocument,
} from "../shared/documents.js";

const { documentVault: vaults, documents: docs, documentParts: parts, passkeys } = schema;

const b64 = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/);
const sealedKey = b64(400);
const pairSchema = z.object({ publicKey: b64(200), privateKey: b64(600) });
const createVaultSchema = pairSchema.extend({ id: z.uuid(), proof: b64(64), vaultKey: sealedKey, cert: sealedKey });
const approveSchema = z.object({ publicKey: b64(200), vaultKey: sealedKey, cert: sealedKey, version: z.number().int() });
const rotateSchema = z.object({
  version: z.number().int(),
  proof: b64(64),
  documents: z.record(z.uuid(), sealedKey),
  members: z.record(z.string().max(1400), z.object({ vaultKey: sealedKey, cert: sealedKey })),
});
const metaSchema = b64(16_000);
const createSchema = z.object({
  id: z.uuid(),
  key: sealedKey,
  meta: metaSchema,
  size: z.number().int().min(SEAL_OVERHEAD + 1).max(MAX_FILE_BYTES + SEAL_OVERHEAD),
});

const hashProof = (proof: string) => createHash("sha256").update(proof).digest("hex");
const ID = ":id{[0-9a-fA-F-]{36}}";
const MEMBER = ":passkeyId{[A-Za-z0-9_-]+}";
const PART = ":part{[0-9]{1,2}}";

const toSealed = (d: typeof docs.$inferSelect): SealedDocument => ({
  id: d.id,
  key: d.key,
  meta: d.meta,
  size: d.size,
  parts: d.parts,
  createdBy: d.createdBy,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
});

type VaultEnv = { Variables: AppEnv["Variables"] & { vaultId: string } };

const requireProof = createMiddleware<VaultEnv>(async (c, next) => {
  const vault = await db.query.documentVault.findFirst();
  if (!vault) return c.json({ error: "Documents aren't set up yet" }, 409);
  const given = Buffer.from(hashProof(c.req.header(PROOF_HEADER) ?? ""));
  if (!timingSafeEqual(given, Buffer.from(vault.proofHash))) return c.json({ error: "Unlock your documents first" }, 403);
  c.set("vaultId", vault.id);
  await next();
});

const body = (c: Context) => c.req.json().catch(() => null);

export const documentRoutes = new Hono<VaultEnv>();

documentRoutes.get("/", async (c) => {
  const passkeyId = c.get("session").passkeyId;
  const [vault, rows, holders] = await Promise.all([
    db.query.documentVault.findFirst(),
    db.query.documents.findMany({ where: eq(docs.ready, true), orderBy: asc(docs.createdAt) }),
    db.query.passkeys.findMany({ where: isNotNull(passkeys.docPublicKey), orderBy: asc(passkeys.createdAt) }),
  ]);
  const me = holders.find((p) => p.id === passkeyId);
  return c.json({
    vault: vault ? { id: vault.id, version: vault.version, rotate: vault.rotate } : null,
    mine: me ? { passkeyId: me.id, publicKey: me.docPublicKey!, privateKey: me.docPrivateKey!, vaultKey: me.vaultKey } : null,
    members: vault
      ? holders
          .filter((p) => p.vaultKey || p.accessRequestedAt)
          .map((p): DocMember => ({
            passkeyId: p.id,
            userId: p.userId,
            provider: p.provider,
            publicKey: p.docPublicKey!,
            approved: Boolean(p.vaultKey),
            cert: p.vaultCert,
            requestedAt: p.accessRequestedAt?.toISOString() ?? null,
          }))
      : [],
    documents: vault && me?.vaultKey ? rows.map(toSealed) : [],
  } satisfies DocumentsResponse);
});

const NEEDS_FACE_ID = { error: "Set up Face ID on this device first" };

// The first person sets Documents up and has access from the start.
documentRoutes.post("/vault", async (c) => {
  const r = createVaultSchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid vault" }, 400);
  const passkeyId = c.get("session").passkeyId;
  if (!passkeyId) return c.json(NEEDS_FACE_ID, 409);
  const { id, proof, publicKey, privateKey, vaultKey, cert } = r.data;
  const made = await db.transaction(async (tx) => {
    // The unique singleton column settles a race between two phones setting up at once.
    const [v] = await tx.insert(vaults).values({ id, proofHash: hashProof(proof) }).onConflictDoNothing().returning({ id: vaults.id });
    if (!v) return false;
    await tx.update(passkeys).set(NO_ACCESS);
    await tx
      .update(passkeys)
      .set({ docPublicKey: publicKey, docPrivateKey: privateKey, vaultKey, vaultCert: cert, accessApprovedAt: new Date(), accessApprovedBy: c.get("user").id })
      .where(eq(passkeys.id, passkeyId));
    return true;
  });
  return made ? c.json({ ok: true }, 201) : c.json({ error: "Documents were just set up by someone else. Ask for access instead." }, 409);
});

const NO_ACCESS = { docPublicKey: null, docPrivateKey: null, vaultKey: null, vaultCert: null, accessRequestedAt: null, accessApprovedAt: null, accessApprovedBy: null };

// ---- Who has access ----

documentRoutes.post("/access", async (c) => {
  const r = pairSchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid key" }, 400);
  const passkeyId = c.get("session").passkeyId;
  if (!passkeyId) return c.json(NEEDS_FACE_ID, 409);
  const before = await db.query.passkeys.findFirst({ where: eq(passkeys.id, passkeyId) });
  // Only while there's no access: an approved key pair can't be swapped for another.
  const [asked] = await db
    .update(passkeys)
    .set({ docPublicKey: r.data.publicKey, docPrivateKey: r.data.privateKey, accessRequestedAt: new Date() })
    .where(and(eq(passkeys.id, passkeyId), isNull(passkeys.vaultKey)))
    .returning({ id: passkeys.id });
  if (!asked) return c.json({ error: "This device already has access" }, 409);
  if (before?.accessRequestedAt) return c.json({ ok: true }); // they've been told
  const approvers = await db.selectDistinct({ id: passkeys.userId }).from(passkeys).where(and(isNotNull(passkeys.vaultKey), ne(passkeys.id, passkeyId)));
  waitUntil(
    Promise.all(
      approvers.map((u) => pushToUser(u.id, { title: "Approve access to Documents?", body: "Another device is asking to open your shared documents. Approve it only if it's one of yours.", url: "/#documents", tag: "documents-access" })),
    ),
  );
  return c.json({ ok: true });
});

documentRoutes.post(`/access/${MEMBER}/approve`, requireProof, async (c) => {
  const r = approveSchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid approval" }, 400);
  const done = await db.transaction(async (tx) => {
    const [vault] = await tx.select().from(vaults).for("update");
    if (vault?.version !== r.data.version) return false;
    // The public key must still be the one the approver compared.
    const rows = await tx
      .update(passkeys)
      .set({ vaultKey: r.data.vaultKey, vaultCert: r.data.cert, accessRequestedAt: null, accessApprovedAt: new Date(), accessApprovedBy: c.get("user").id })
      .where(and(eq(passkeys.id, c.req.param("passkeyId")), eq(passkeys.docPublicKey, r.data.publicKey), isNull(passkeys.vaultKey), isNotNull(passkeys.accessRequestedAt)))
      .returning({ id: passkeys.id });
    return rows.length > 0;
  });
  return done ? c.json({ ok: true }) : c.json({ error: "The request changed. Check it again." }, 409);
});

// Turn down a request, or take access away. After a removal the vault key gets replaced.
documentRoutes.delete(`/access/${MEMBER}`, requireProof, async (c) => {
  const id = c.req.param("passkeyId");
  const res = await db.transaction(async (tx) => {
    await tx.select().from(vaults).for("update");
    const holders = await tx.select({ id: passkeys.id, vaultKey: passkeys.vaultKey }).from(passkeys).where(isNotNull(passkeys.docPublicKey));
    const target = holders.find((p) => p.id === id);
    if (!target) return 404;
    if (target.vaultKey && holders.filter((p) => p.vaultKey).length === 1) return 409;
    await tx.update(passkeys).set(NO_ACCESS).where(eq(passkeys.id, id));
    if (target.vaultKey) await tx.update(vaults).set({ rotate: true });
    return 200;
  });
  if (res === 404) return c.json({ error: "not found" }, 404);
  if (res === 409) return c.json({ error: "That's the only device that can open the documents" }, 409);
  return c.json({ ok: true });
});

// A new vault key: every document key and every member's copy, replaced together or not at all.
documentRoutes.post("/vault/rotate", requireProof, async (c) => {
  const r = rotateSchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid keys" }, 400);
  const { version, proof, documents, members } = r.data;
  const done = await db.transaction(async (tx) => {
    const [vault] = await tx.select().from(vaults).for("update");
    if (vault?.version !== version) return false;
    // An upload still under way has the old key; it will be asked to start again.
    await tx.delete(docs).where(eq(docs.ready, false));
    const rows = await tx.select({ id: docs.id }).from(docs);
    const holders = await tx.select({ id: passkeys.id }).from(passkeys).where(isNotNull(passkeys.vaultKey));
    if (!sameKeys(rows, documents) || !sameKeys(holders, members)) return false;
    for (const [id, key] of Object.entries(documents)) await tx.update(docs).set({ key }).where(eq(docs.id, id));
    for (const [id, m] of Object.entries(members)) await tx.update(passkeys).set({ vaultKey: m.vaultKey, vaultCert: m.cert }).where(eq(passkeys.id, id));
    await tx.update(vaults).set({ version: version + 1, rotate: false, proofHash: hashProof(proof), updatedAt: new Date() });
    return true;
  });
  return done ? c.json({ ok: true }) : c.json({ error: "Something changed meanwhile. Try again." }, 409);
});

const sameKeys = (rows: { id: string }[], given: Record<string, unknown>) => rows.length === Object.keys(given).length && rows.every((r) => r.id in given);

// Nobody can open them any more: delete everything and start again. Asks for the account password.
documentRoutes.post("/vault/reset", async (c) => {
  const r = z.object({ password: z.string().min(1).max(MAX_PASSWORD_CHARS) }).safeParse(await body(c));
  if (!r.success) return c.json({ error: "Your account password is needed" }, 400);
  const ok = await confirmPassword(c, c.get("user"), r.data.password);
  // Not 401: the app treats that as "signed out".
  if (!ok.ok) return c.json({ error: ok.status === 429 ? "Too many attempts, try again in a few minutes" : "Wrong password" }, ok.status === 429 ? 429 : 403);
  await db.transaction(async (tx) => {
    await tx.delete(vaults);
    await tx.update(passkeys).set(NO_ACCESS);
  });
  return c.json({ ok: true });
});

documentRoutes.post("/", requireProof, async (c) => {
  const r = createSchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid document" }, 400);
  // Uploads that never finished
  await db.delete(docs).where(and(eq(docs.ready, false), lt(docs.createdAt, new Date(Date.now() - 86400000))));
  const [{ count, bytes }] = await db
    .select({ count: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${docs.size}), 0)::float8` })
    .from(docs);
  if (count >= MAX_DOCUMENTS || bytes + r.data.size > MAX_VAULT_BYTES) return c.json({ error: "Documents are full. Delete something first." }, 409);
  const made = await db
    .insert(docs)
    .values({ ...r.data, vaultId: c.get("vaultId"), parts: partCount(r.data.size), createdBy: c.get("user").id })
    .onConflictDoNothing()
    .returning({ id: docs.id });
  return made.length ? c.json({ ok: true }, 201) : c.json({ error: "Already exists" }, 409);
});

/** Exactly how many bytes part n of a file must have. */
const expectedBytes = (size: number, part: number) => Math.min(PART_BYTES, size - part * PART_BYTES);

documentRoutes.put(`/${ID}/parts/${PART}`, requireProof, async (c) => {
  const doc = await db.query.documents.findFirst({ where: eq(docs.id, c.req.param("id")) });
  const part = Number(c.req.param("part"));
  if (!doc || part >= doc.parts) return c.json({ error: "not found" }, 404);
  // A finished document never changes; a new version is a new document.
  if (doc.ready) return c.json({ error: "Already uploaded" }, 409);
  const data = Buffer.from(await c.req.arrayBuffer());
  if (data.length !== expectedBytes(doc.size, part)) return c.json({ error: "Wrong size" }, 400);
  await db.insert(parts).values({ documentId: doc.id, part, data }).onConflictDoUpdate({ target: [parts.documentId, parts.part], set: { data } });
  return c.json({ ok: true });
});

documentRoutes.post(`/${ID}/ready`, requireProof, async (c) => {
  const doc = await db.query.documents.findFirst({ where: eq(docs.id, c.req.param("id")) });
  if (!doc) return c.json({ error: "not found" }, 404);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(parts).where(eq(parts.documentId, doc.id));
  if (n !== doc.parts) return c.json({ error: "The upload didn't finish" }, 409);
  const [done] = await db.update(docs).set({ ready: true }).where(eq(docs.id, doc.id)).returning();
  return c.json(toSealed(done));
});

documentRoutes.get(`/${ID}/parts/${PART}`, async (c) => {
  // Encrypted either way, but there's no reason to hand it to a device without access.
  const passkeyId = c.get("session").passkeyId;
  const mine = passkeyId ? await db.query.passkeys.findFirst({ where: eq(passkeys.id, passkeyId) }) : null;
  if (!mine?.vaultKey) return c.json({ error: "This device has no access to Documents" }, 403);
  const row = await db.query.documentParts.findFirst({
    where: and(eq(parts.documentId, c.req.param("id")), eq(parts.part, Number(c.req.param("part")))),
  });
  if (!row) return c.json({ error: "not found" }, 404);
  return c.body(new Uint8Array(row.data), 200, { "Content-Type": "application/octet-stream" });
});

documentRoutes.patch(`/${ID}`, requireProof, async (c) => {
  const r = z.object({ meta: metaSchema }).safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid document" }, 400);
  const [d] = await db.update(docs).set({ meta: r.data.meta, updatedAt: new Date() }).where(eq(docs.id, c.req.param("id"))).returning();
  return d ? c.json(toSealed(d)) : c.json({ error: "not found" }, 404);
});

documentRoutes.delete(`/${ID}`, requireProof, async (c) => {
  const gone = await db.delete(docs).where(eq(docs.id, c.req.param("id"))).returning({ id: docs.id });
  return gone.length ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
});
