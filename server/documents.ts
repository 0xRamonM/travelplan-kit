// Encrypted documents. The phone encrypts names and files before sending them, so this
// file only stores and returns sealed bytes; it holds no key and can't open anything.
//
// Two locks on changes: a session (every route here), and for anything that adds, edits,
// deletes or re-keys, a proof that the caller has unlocked the vault. A stolen session
// alone can neither read a document nor damage one.
import { createHash, timingSafeEqual } from "node:crypto";
import { and, asc, eq, lt, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { confirmPassword, MAX_PASSWORD_CHARS, type AppEnv } from "./auth.js";
import { db, schema } from "./db.js";
import {
  MAX_DOCUMENTS,
  MAX_FILE_BYTES,
  MAX_VAULT_BYTES,
  MIN_ITERATIONS,
  PART_BYTES,
  PROOF_HEADER,
  SEAL_OVERHEAD,
  partCount,
  type DocumentsResponse,
  type SealedDocument,
} from "../shared/documents.js";

const { documentVault: vaults, documents: docs, documentParts: parts } = schema;

const b64 = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/);
const keySchema = z.object({
  salt: b64(64),
  iterations: z.number().int().min(MIN_ITERATIONS).max(10_000_000),
  wrappedKey: b64(200),
});
const createVaultSchema = keySchema.extend({ id: z.uuid(), proof: b64(64) });
const metaSchema = b64(16_000);
const createSchema = z.object({
  id: z.uuid(),
  meta: metaSchema,
  size: z.number().int().min(SEAL_OVERHEAD + 1).max(MAX_FILE_BYTES + SEAL_OVERHEAD),
});

const hashProof = (proof: string) => createHash("sha256").update(proof).digest("hex");
const ID = ":id{[0-9a-fA-F-]{36}}";
const PART = ":part{[0-9]{1,2}}";

const toSealed = (d: typeof docs.$inferSelect): SealedDocument => ({
  id: d.id,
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
  const vault = await db.query.documentVault.findFirst();
  const rows = vault ? await db.query.documents.findMany({ where: eq(docs.ready, true), orderBy: asc(docs.createdAt) }) : [];
  return c.json({
    vault: vault ? { id: vault.id, salt: vault.salt, iterations: vault.iterations, wrappedKey: vault.wrappedKey } : null,
    documents: rows.map(toSealed),
  } satisfies DocumentsResponse);
});

documentRoutes.post("/vault", async (c) => {
  const r = createVaultSchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid vault" }, 400);
  const { proof, ...vault } = r.data;
  // The unique singleton column settles a race between two phones setting up at once.
  const made = await db.insert(vaults).values({ ...vault, proofHash: hashProof(proof) }).onConflictDoNothing().returning({ id: vaults.id });
  return made.length ? c.json({ ok: true }, 201) : c.json({ error: "Documents are already set up. Unlock them with the passphrase." }, 409);
});

// New passphrase: the same vault key, encrypted again.
documentRoutes.put("/vault/key", requireProof, async (c) => {
  const r = keySchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid key" }, 400);
  await db.update(vaults).set({ ...r.data, updatedAt: new Date() }).where(eq(vaults.id, c.get("vaultId")));
  return c.json({ ok: true });
});

// Passphrase lost: delete everything and start again. Asks for the account password.
documentRoutes.post("/vault/reset", async (c) => {
  const r = z.object({ password: z.string().min(1).max(MAX_PASSWORD_CHARS) }).safeParse(await body(c));
  if (!r.success) return c.json({ error: "Your account password is needed" }, 400);
  const ok = await confirmPassword(c, c.get("user"), r.data.password);
  // Not 401: the app treats that as "signed out".
  if (!ok.ok) return c.json({ error: ok.status === 429 ? "Too many attempts, try again in a few minutes" : "Wrong password" }, ok.status === 429 ? 429 : 403);
  await db.delete(vaults);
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
