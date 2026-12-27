// The diary: a shared page per day. Both people read everything; each changes only their own.
import { and, asc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { waitUntil } from "@vercel/functions";
import type { AppEnv } from "./auth.js";
import { listItems, listUsers } from "./data.js";
import { db, schema } from "./db.js";
import { deleteFile, filesReady, readStoredFile, saveFile } from "./files.js";
import { canTranscribe, tidy, transcribe } from "./transcribe.js";
import { addDays } from "../shared/time.js";
import { MAX_PHOTOS, MAX_TEXT, MAX_VOICES, MAX_VOICE_SECONDS, PEAKS, PHOTO_TYPES, VOICE_TYPES, type DiaryMedia, type DiaryResponse } from "../shared/diary.js";

const { diaryMedia: media, diaryNotes: notes } = schema;

const MAX_BYTES = 4.2 * 1024 * 1024; // Vercel's limit for a whole request is 4.5 MB
const MAX_SMALL_BYTES = 80 * 1024;
const MAX_ATTEMPTS = 5;
const STUCK_MS = 6 * 60_000;

const columns = {
  id: media.id,
  day: media.day,
  userId: media.userId,
  kind: media.kind,
  type: media.type,
  width: media.width,
  height: media.height,
  seconds: media.seconds,
  peaks: media.peaks,
  state: media.state,
  text: media.text,
  transcript: media.transcript,
  createdAt: media.createdAt,
};
type Row = Pick<typeof media.$inferSelect, keyof typeof columns>;
const toMedia = (r: Row): DiaryMedia => ({
  ...r,
  kind: r.kind as DiaryMedia["kind"],
  state: r.state as DiaryMedia["state"],
  createdAt: r.createdAt.toISOString(),
});
const findMedia = async (id: string) => (await db.select(columns).from(media).where(eq(media.id, id)))[0];

// A day that has started somewhere on Earth
const daySchema = z.iso.date().refine((d) => d >= "2000-01-01" && d <= addDays(new Date().toISOString().slice(0, 10), 1));
const textSchema = z.object({ text: z.string().max(MAX_TEXT) });
const metaSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("photo"), type: z.enum(PHOTO_TYPES), width: z.number().int().min(1).max(20_000), height: z.number().int().min(1).max(20_000) }),
  z.object({
    kind: z.literal("voice"),
    type: z.enum(VOICE_TYPES),
    seconds: z.number().int().min(1).max(MAX_VOICE_SECONDS + 5),
    peaks: z.array(z.number().int().min(0).max(100)).max(PEAKS),
  }),
]);

/** The file really is what it says it is. */
function looksLike(data: Buffer, type: string) {
  if (type === "image/jpeg") return data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (type === "audio/mp4") return data.subarray(4, 8).toString("latin1") === "ftyp";
  if (type === "audio/webm") return data.subarray(0, 4).toString("hex") === "1a45dfa3";
  return data.subarray(0, 4).toString("latin1") === "OggS";
}

const DAY = ":day{[0-9]{4}-[0-9]{2}-[0-9]{2}}";
const ID = ":id{[0-9a-fA-F-]{36}}";
const body = (c: Context) => c.req.json().catch(() => null);

export const diaryRoutes = new Hono<AppEnv>();

diaryRoutes.get("/", async (c) => {
  const [n, m] = await Promise.all([
    db.select({ day: notes.day, userId: notes.userId, text: notes.text }).from(notes).orderBy(asc(notes.day)),
    db.select(columns).from(media).orderBy(asc(media.day), asc(media.createdAt)),
  ]);
  return c.json({ transcribes: canTranscribe(), notes: n, media: m.map(toMedia) } satisfies DiaryResponse);
});

diaryRoutes.put(`/${DAY}/note`, async (c) => {
  const day = daySchema.safeParse(c.req.param("day"));
  const r = textSchema.safeParse(await body(c));
  if (!day.success || !r.success) return c.json({ error: "Invalid note" }, 400);
  const userId = c.get("user").id;
  const text = r.data.text.trim();
  if (!text) await db.delete(notes).where(and(eq(notes.day, day.data), eq(notes.userId, userId)));
  else
    await db
      .insert(notes)
      .values({ day: day.data, userId, text })
      .onConflictDoUpdate({ target: [notes.day, notes.userId], set: { text, updatedAt: new Date() } });
  return c.json({ day: day.data, userId, text });
});

// The phone picks the id and may send the same file again after a lost connection: it's added once.
diaryRoutes.put(`/${DAY}/media/${ID}`, async (c) => {
  if (!filesReady()) return c.json({ error: "Diary storage isn't set up on the server yet" }, 503);
  const id = c.req.param("id").toLowerCase();
  const userId = c.get("user").id;
  const day = daySchema.safeParse(c.req.param("day"));
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  const small = form?.get("small");
  let meta: unknown = null;
  try {
    meta = JSON.parse(String(form?.get("meta")));
  } catch {
    /* refused below */
  }
  const r = metaSchema.safeParse(meta);
  if (!day.success || !r.success || !(file instanceof File)) return c.json({ error: "Invalid file" }, 400);
  if (file.size > MAX_BYTES || (small instanceof File && small.size > MAX_SMALL_BYTES)) return c.json({ error: "That file is too large" }, 413);
  const data = Buffer.from(await file.arrayBuffer());
  const tiny = r.data.kind === "photo" && small instanceof File ? Buffer.from(await small.arrayBuffer()) : null;
  if (!looksLike(data, r.data.type) || (tiny && !looksLike(tiny, "image/jpeg"))) return c.json({ error: "That file can't be read" }, 415);

  const had = await findMedia(id);
  if (had) return had.userId === userId ? c.json(toMedia(had)) : c.json({ error: "Invalid file" }, 409);
  const { kind } = r.data;
  const max = kind === "photo" ? MAX_PHOTOS : MAX_VOICES;
  const count = await db.$count(media, and(eq(media.day, day.data), eq(media.userId, userId), eq(media.kind, kind)));
  if (count >= max) return c.json({ error: `Up to ${max} ${kind === "photo" ? "photos" : "voice notes"} each per day` }, 409);

  // The file first: a row must never point at nothing.
  await saveFile(id, data, r.data.type);
  await db
    .insert(media)
    .values({ id, day: day.data, userId, size: data.length, small: tiny, state: kind === "voice" ? "waiting" : "ready", ...r.data })
    .onConflictDoNothing();
  const row = await findMedia(id);
  if (!row || row.userId !== userId) return c.json({ error: "Invalid file" }, 409);
  if (kind === "voice") waitUntil(writeDown(id));
  return c.json(toMedia(row), 201);
});

const FILE_HEADERS = { "Content-Disposition": "inline" };

diaryRoutes.get(`/media/${ID}`, async (c) => {
  const row = await findMedia(c.req.param("id"));
  const data = row && (await readStoredFile(row.id));
  if (!row || !data) return c.json({ error: "not found" }, 404);
  return c.body(data instanceof ReadableStream ? data : new Uint8Array(data), 200, { ...FILE_HEADERS, "Content-Type": row.type });
});

diaryRoutes.get(`/media/${ID}/small`, async (c) => {
  const [row] = await db.select({ small: media.small }).from(media).where(eq(media.id, c.req.param("id")));
  if (!row?.small) return c.json({ error: "not found" }, 404);
  return c.body(new Uint8Array(row.small), 200, { ...FILE_HEADERS, "Content-Type": "image/jpeg" });
});

const mine = (c: Context<AppEnv>, id: string) => and(eq(media.id, id), eq(media.userId, c.get("user").id));

// Correct what a voice note says
diaryRoutes.patch(`/media/${ID}`, async (c) => {
  const r = textSchema.safeParse(await body(c));
  if (!r.success) return c.json({ error: "Invalid text" }, 400);
  const [row] = await db
    .update(media)
    .set({ text: r.data.text.trim(), state: "ready" })
    .where(and(mine(c, c.req.param("id")), eq(media.kind, "voice")))
    .returning(columns);
  return row ? c.json(toMedia(row)) : c.json({ error: "not found" }, 404);
});

diaryRoutes.post(`/media/${ID}/retry`, async (c) => {
  const [row] = await db
    .update(media)
    .set({ attempts: 0, state: "waiting" })
    .where(and(mine(c, c.req.param("id")), eq(media.state, "failed")))
    .returning(columns);
  if (!row) return c.json({ error: "Nothing to retry" }, 409);
  waitUntil(writeDown(row.id));
  return c.json(toMedia(row));
});

diaryRoutes.delete(`/media/${ID}`, async (c) => {
  const id = c.req.param("id");
  const [row] = await db.delete(media).where(mine(c, id)).returning({ id: media.id });
  if (row) await deleteFile(row.id).catch((err) => console.error("diary: a deleted file stayed in storage:", row.id, err instanceof Error ? err.message : ""));
  // Gone already counts as deleted: phones may ask twice.
  return c.json({ ok: true });
});

// ---- Writing down voice notes ----

const bytesOf = async (file: ReadableStream<Uint8Array> | Buffer) =>
  file instanceof ReadableStream ? new Uint8Array(await new Response(file).arrayBuffer()) : new Uint8Array(file);

/** Turn one voice note into text. Never throws; what doesn't work now is tried again by the hourly tick. */
export async function writeDown(id: string): Promise<boolean> {
  if (!canTranscribe()) return false;
  // Claimed in one step, so two workers never write down the same note.
  const [row] = await db
    .update(media)
    .set({ state: "writing", startedAt: new Date(), attempts: sql`${media.attempts} + 1` })
    .where(and(eq(media.id, id), eq(media.kind, "voice"), unwritten()))
    .returning(columns);
  if (!row) return false;
  try {
    let { transcript } = row;
    if (transcript === null) {
      const file = await readStoredFile(id);
      if (!file) throw new Error("the recording is missing");
      transcript = await transcribe(await bytesOf(file), row.type);
      await db.update(media).set({ transcript }).where(eq(media.id, id));
    }
    const [users, items] = await Promise.all([listUsers(), listItems({ from: addDays(row.day, -1), to: addDays(row.day, 1) })]);
    const text = await tidy(transcript, {
      speaker: users.find((u) => u.id === row.userId)?.name ?? "One of them",
      travellers: users.map((u) => u.name),
      day: row.day,
      plans: items.filter((i) => i.status !== "cancelled").slice(0, 25).map((i) => [i.title, i.locationName].filter(Boolean).join(", ")),
    });
    // Only if it's still ours: they may have typed their own words meanwhile.
    await db.update(media).set({ text: text.slice(0, MAX_TEXT), state: "ready" }).where(and(eq(media.id, id), eq(media.state, "writing")));
    return true;
  } catch (err) {
    console.error("diary: a voice note wasn't written down:", err instanceof Error ? err.message : "unknown");
    await db.update(media).set({ state: "failed" }).where(and(eq(media.id, id), eq(media.state, "writing")));
    return false;
  }
}

const unwritten = () => or(inArray(media.state, ["waiting", "failed"]), and(eq(media.state, "writing"), lt(media.startedAt, new Date(Date.now() - STUCK_MS))));

/** Voice notes that are still not text: the key was missing, or a service was down. */
export async function writeDownWaiting(limit = 4): Promise<number> {
  if (!canTranscribe()) return 0;
  const rows = await db
    .select({ id: media.id })
    .from(media)
    .where(and(eq(media.kind, "voice"), unwritten(), lt(media.attempts, MAX_ATTEMPTS)))
    .orderBy(asc(media.createdAt))
    .limit(limit);
  const done = await Promise.all(rows.map((r) => writeDown(r.id)));
  return done.filter(Boolean).length;
}

/** Someone has added something to this day. */
export async function diaryHasDay(day: string): Promise<boolean> {
  const [n, m] = await Promise.all([db.$count(notes, eq(notes.day, day)), db.$count(media, eq(media.day, day))]);
  return n + m > 0;
}
