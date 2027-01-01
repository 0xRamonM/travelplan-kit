import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "./db.js";
import { NOTIFY_CATEGORIES, type NotifyCategory } from "../shared/items.js";
import { tick } from "./notify/engine.js";
import { pushConfigured, pushToUser } from "./notify/push.js";
import {
  addDeadline,
  deadlineInputSchema,
  deleteDeadline,
  deletePushSubscription,
  listChecklists,
  listDeadlines,
  listNotifications,
  markAllRead,
  pushSubscriptionSchema,
  savePushSubscription,
  setDeadlineStatus,
  toggleChecklistStep,
} from "./notify/store.js";

const validTz = (v: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
};
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { bodyLimit } from "hono/body-limit";
import { login, logout, logoutOthers, requireUser, MAX_PASSWORD_CHARS, type AppEnv } from "./auth.js";
import { faceIdRoutes, passkeyRoutes } from "./passkeys.js";
import {
  createExpense,
  createItem,
  deleteExpense,
  deleteItem,
  expenseInputSchema,
  getTrip,
  itemInputSchema,
  itemPatchSchema,
  listExpenses,
  listItems,
  listUsers,
  tripPatchSchema,
  updateExpense,
  updateItem,
  updateTrip,
} from "./data.js";
import { getRates } from "./rates.js";
import { deleteMemory, listMemories, MemoryError, saveMemory } from "./agent/memory.js";
import {
  chatFileKind,
  chatFileSchema,
  conversationForUi,
  latestConversation,
  newConversation,
  purgeOldConversations,
  runChat,
  uploadChatFile,
} from "./agent/chat.js";
import { fillCities, needsCities } from "./agent/cities.js";
import { decideSuggestion, generateIdeas, listPlaceIdeas, startIdeas } from "./agent/ideas.js";
import { documentRoutes } from "./documents.js";
import { diaryRoutes } from "./diary.js";
import { waitUntil } from "@vercel/functions";
import { bareAddress, verifyWebhook, type ReceivedEvent } from "./inbound/resend.js";
import { htmlToText } from "./inbound/extract.js";
import {
  approveProposal,
  archiveEmail,
  dismissProposal,
  removeProposal,
  getEmailBody,
  listInbox,
  markForRetry,
  processEmail,
  receiveEmail,
  undoResolved,
} from "./inbound/inbox.js";

const app = new Hono<AppEnv>().basePath("/api");

app.onError((err, c) => {
  // Message and stack only: database errors carry the query's values, which don't belong in logs.
  console.error(`${c.req.method} ${c.req.path} failed:`, err instanceof Error ? (err.stack ?? err.message) : String(err));
  return c.json({ error: "Something went wrong" }, 500);
});

// Vercel caps request bodies at 4.5 MB; nothing here needs more.
app.use("*", bodyLimit({ maxSize: 4.5 * 1024 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) }));

app.use("*", async (c, next) => {
  // The session cookie is SameSite=Lax, which already keeps other sites from sending it with
  // a POST. This is a second lock: a browser request that changes data must come from this site.
  // Resend's webhook and the cron call come from servers and carry neither header.
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    let foreign = site === "cross-site";
    if (origin) {
      try {
        foreign ||= new URL(origin).host !== (c.req.header("x-forwarded-host") ?? c.req.header("host"));
      } catch {
        foreign = true;
      }
    }
    if (foreign) return c.json({ error: "forbidden" }, 403);
  }
  await next();
  // Trip data must never sit in a shared or browser HTTP cache.
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
});

const parse = async <S extends z.ZodTypeAny>(schema: S, body: unknown) => {
  const r = schema.safeParse(body);
  return r.success ? { data: r.data as z.infer<S> } : { error: z.flattenError(r.error) };
};

app.get("/health", (c) => c.json({ ok: true }));

app.post("/auth/login", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const r = await parse(z.object({ email: z.string().min(3).max(320), password: z.string().min(1).max(MAX_PASSWORD_CHARS) }), body);
  if ("error" in r) return c.json({ error: "Email and password required" }, 400);
  const res = await login(c, r.data.email, r.data.password);
  if (!res.ok) {
    return c.json(
      { error: res.status === 429 ? "Too many attempts, try again in a few minutes" : "Wrong email or password" },
      res.status,
    );
  }
  return c.json(res.session);
});

app.post("/auth/logout", async (c) => {
  await logout(c);
  return c.json({ ok: true });
});

// Face ID: signing in, unlocking and locking. These work on a locked session.
app.route("/auth", faceIdRoutes);

// Resend Inbound webhook. No session: it is authenticated by its Svix signature,
// and only mail from the two users' addresses (with passing DKIM/DMARC) is kept.
app.post("/inbound/resend", async (c) => {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return c.json({ error: "RESEND_WEBHOOK_SECRET is not set" }, 503);
  const raw = await c.req.text();
  const signed = verifyWebhook(
    raw,
    { id: c.req.header("svix-id"), timestamp: c.req.header("svix-timestamp"), signature: c.req.header("svix-signature") },
    secret,
  );
  if (!signed) return c.json({ error: "invalid signature" }, 401);
  let event: { type?: string; data?: ReceivedEvent };
  try {
    event = JSON.parse(raw);
  } catch {
    return c.json({ error: "invalid json" }, 400);
  }
  if (event.type !== "email.received" || !event.data?.email_id) return c.json({ ok: true, ignored: "event_type" });
  const r = await receiveEmail(event.data);
  // 200 even when rejected, so Resend does not keep retrying mail we will never accept.
  if ("reason" in r) {
    console.warn("inbound email rejected:", r.reason, bareAddress(event.data.from ?? ""));
    return c.json({ ok: true, ignored: r.reason });
  }
  // Extraction can outlast the webhook timeout; finish it after responding.
  if (!r.duplicate && !("notice" in r)) waitUntil(processEmail(r.id));
  return c.json({ ok: true, id: r.id, duplicate: r.duplicate ?? false });
});

// Hourly trigger from Vercel Cron, which sends CRON_SECRET as a bearer token. vercel.json lists
// 24 daily jobs, one per hour, because the free plan only allows jobs that run once a day.
app.get("/cron/tick", async (c) => {
  const secret = process.env.CRON_SECRET;
  const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const log = await tick();
  // Counts only: the caller doesn't need more, and logs shouldn't hold names or plans.
  return c.json({ ok: true, events: log.length });
});

// Everything below needs a session that is unlocked.
app.use("*", requireUser);

// Ends every other session of this person: a lost phone, a browser they forgot to sign out of.
app.post("/auth/logout-others", async (c) => c.json({ ok: true, ended: await logoutOthers(c, c.get("user").id) }));

app.get("/bootstrap", async (c) => {
  const [trip, users, me] = await Promise.all([
    getTrip(),
    listUsers(),
    db.query.users.findFirst({ where: eq(schema.users.id, c.get("user").id) }),
  ]);
  return c.json({
    trip,
    users,
    me: { ...c.get("user"), tz: me?.tz ?? null, notifyPrefs: me?.notifyPrefs ?? {} },
    inboundAddress: process.env.INBOUND_ADDRESS || null,
    pushKey: process.env.VAPID_PUBLIC_KEY || null,
  });
});

// The phone's time zone (reminders go out at 9:00 there) and reminder choices.
app.patch("/me", async (c) => {
  const r = await parse(
    z.object({
      tz: z.string().max(64).refine(validTz).optional(),
      notifyPrefs: z.partialRecord(z.enum(NOTIFY_CATEGORIES.map((n) => n.id) as [NotifyCategory, ...NotifyCategory[]]), z.boolean()).optional(),
    }),
    await c.req.json(),
  );
  if ("error" in r) return c.json({ error: r.error }, 400);
  const me = await db.query.users.findFirst({ where: eq(schema.users.id, c.get("user").id) });
  await db
    .update(schema.users)
    .set({
      ...(r.data.tz ? { tz: r.data.tz } : {}),
      ...(r.data.notifyPrefs ? { notifyPrefs: { ...(me?.notifyPrefs ?? {}), ...r.data.notifyPrefs } } : {}),
    })
    .where(eq(schema.users.id, c.get("user").id));
  return c.json({ ok: true });
});

// ---- Push ----

app.post("/push/subscribe", async (c) => {
  const r = await parse(pushSubscriptionSchema, await c.req.json());
  if ("error" in r) return c.json({ error: "Invalid subscription" }, 400);
  await savePushSubscription(c.get("user").id, r.data, c.req.header("user-agent")?.slice(0, 300) ?? null);
  return c.json({ ok: true });
});

app.post("/push/unsubscribe", async (c) => {
  const r = await parse(z.object({ endpoint: z.string().url() }), await c.req.json());
  if ("error" in r) return c.json({ error: "Invalid" }, 400);
  await deletePushSubscription(r.data.endpoint, c.get("user").id);
  return c.json({ ok: true });
});

app.post("/push/test", async (c) => {
  if (!pushConfigured()) return c.json({ error: "Push keys are not set on the server" }, 503);
  const sent = await pushToUser(c.get("user").id, { title: "Travel Plan", body: "Notifications are working ✓", url: "/#settings", tag: "test" });
  return sent ? c.json({ ok: true, sent }) : c.json({ error: "No device is subscribed yet" }, 409);
});

// ---- Deadlines, checklists, notifications ----

app.get("/deadlines", async (c) => c.json(await listDeadlines()));

app.post("/deadlines", async (c) => {
  const r = await parse(deadlineInputSchema, await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  return c.json(await addDeadline(r.data, "manual"), 201);
});

app.patch("/deadlines/:id{[0-9a-fA-F-]{36}}", async (c) => {
  const r = await parse(z.object({ status: z.enum(["open", "done"]) }), await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  const d = await setDeadlineStatus(c.req.param("id"), r.data.status, c.get("user").id);
  return d ? c.json(d) : c.json({ error: "not found" }, 404);
});

app.delete("/deadlines/:id{[0-9a-fA-F-]{36}}", async (c) =>
  (await deleteDeadline(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404),
);

app.get("/checklists", async (c) => c.json(await listChecklists()));

// Pip's memory, viewable and editable by the travellers
app.get("/memories", async (c) => c.json(await listMemories()));
app.put("/memories", async (c) => {
  const r = await parse(z.object({ path: z.string().min(1).max(300), content: z.string().max(20_000) }), await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  try {
    await saveMemory(r.data.path, r.data.content, c.get("user").id);
  } catch (err) {
    if (err instanceof MemoryError) return c.json({ error: err.message }, 400);
    throw err;
  }
  return c.json(await listMemories());
});
app.delete("/memories", async (c) => {
  const path = c.req.query("path");
  if (!path) return c.json({ error: "path required" }, 400);
  try {
    await deleteMemory(path);
  } catch (err) {
    if (err instanceof MemoryError) return c.json({ error: err.message }, 400);
    throw err;
  }
  return c.json(await listMemories());
});

app.post("/checklists/:id{[0-9a-fA-F-]{36}}/steps/:stepId/toggle", async (c) => {
  const cl = await toggleChecklistStep(c.req.param("id"), c.req.param("stepId"), c.get("user").id);
  return cl ? c.json(cl) : c.json({ error: "not found" }, 404);
});

app.get("/notifications", async (c) => c.json(await listNotifications(c.get("user").id)));

app.post("/notifications/read", async (c) => {
  await markAllRead(c.get("user").id);
  return c.json({ ok: true });
});

app.patch("/trip", async (c) => {
  const r = await parse(tripPatchSchema, await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  return c.json(await updateTrip(r.data));
});

app.get("/items", async (c) => c.json(await listItems()));

app.post("/items", async (c) => {
  const r = await parse(itemInputSchema, await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  return c.json(await createItem(r.data, c.get("user").id), 201);
});

app.patch("/items/:id{[0-9a-fA-F-]{36}}", async (c) => {
  const r = await parse(itemPatchSchema, await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  const item = await updateItem(c.req.param("id"), r.data, c.get("user").id);
  return item ? c.json(item) : c.json({ error: "not found" }, 404);
});

app.delete("/items/:id{[0-9a-fA-F-]{36}}", async (c) =>
  (await deleteItem(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404),
);

app.get("/expenses", async (c) => c.json(await listExpenses()));

app.post("/expenses", async (c) => {
  const r = await parse(expenseInputSchema, await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  return c.json(await createExpense(r.data, c.get("user").id), 201);
});

app.patch("/expenses/:id{[0-9a-fA-F-]{36}}", async (c) => {
  const r = await parse(expenseInputSchema.partial(), await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  const e = await updateExpense(c.req.param("id"), r.data);
  return e ? c.json(e) : c.json({ error: "not found" }, 404);
});

app.delete("/expenses/:id{[0-9a-fA-F-]{36}}", async (c) =>
  (await deleteExpense(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404),
);

app.route("/passkeys", passkeyRoutes);
app.route("/documents", documentRoutes);
app.route("/diary", diaryRoutes);

app.get("/rates", async (c) => {
  const trip = await getTrip();
  return c.json({ base: trip.homeCurrency, rates: await getRates(trip.homeCurrency) });
});

app.get("/inbox", async (c) => c.json(await listInbox()));

app.get("/inbox/:id{[0-9a-fA-F-]{36}}/body", async (c) => {
  const body = await getEmailBody(c.req.param("id"));
  if (!body) return c.json({ error: "not found" }, 404);
  // Plain text only; the email's HTML is never sent to the browser.
  return c.json({ text: body.text?.trim() || (body.html ? htmlToText(body.html) : "") });
});

const proposalIndex = (v: string) => (/^\d{1,2}$/.test(v) ? Number(v) : -1);

app.post("/inbox/:id{[0-9a-fA-F-]{36}}/proposals/:index{[0-9]{1,2}}/approve", async (c) => {
  const r = await parse(itemInputSchema, await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  const res = await approveProposal(c.req.param("id"), proposalIndex(c.req.param("index")), r.data, c.get("user").id);
  return "error" in res ? c.json({ error: res.error }, res.status) : c.json(res);
});

app.post("/inbox/:id{[0-9a-fA-F-]{36}}/proposals/:index{[0-9]{1,2}}/remove", async (c) => {
  const email = await removeProposal(c.req.param("id"), proposalIndex(c.req.param("index")));
  return email ? c.json(email) : c.json({ error: "not found" }, 404);
});

app.post("/inbox/:id{[0-9a-fA-F-]{36}}/proposals/:index{[0-9]{1,2}}/dismiss", async (c) => {
  const email = await dismissProposal(c.req.param("id"), proposalIndex(c.req.param("index")));
  return email ? c.json(email) : c.json({ error: "not found" }, 404);
});

app.post("/inbox/:id{[0-9a-fA-F-]{36}}/resolved/:index{[0-9]{1,2}}/undo", async (c) => {
  const email = await undoResolved(c.req.param("id"), proposalIndex(c.req.param("index")), c.get("user").id);
  return email ? c.json(email) : c.json({ error: "not found" }, 404);
});

app.post("/inbox/:id{[0-9a-fA-F-]{36}}/retry", async (c) => {
  if (!process.env.ANTHROPIC_API_KEY) return c.json({ error: "ANTHROPIC_API_KEY is not set on the server" }, 500);
  const id = c.req.param("id");
  if (!(await markForRetry(id))) return c.json({ error: "Nothing to retry" }, 409);
  waitUntil(processEmail(id));
  return c.json({ ok: true });
});

app.post("/inbox/:id{[0-9a-fA-F-]{36}}/archive", async (c) =>
  (await archiveEmail(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404),
);

// ---- Ideas by place ----

app.get("/ideas", async (c) => {
  const naming = await needsCities();
  if (naming) waitUntil(fillCities().catch((err) => console.error("naming the towns of stays failed", err instanceof Error ? err.message : err)));
  return c.json({ naming, places: await listPlaceIdeas() });
});

app.post("/ideas/generate", async (c) => {
  if (!process.env.ANTHROPIC_API_KEY) return c.json({ error: "ANTHROPIC_API_KEY is not set on the server" }, 500);
  const r = await parse(z.object({ key: z.string().min(1).max(200) }), await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  const started = await startIdeas(r.data.key);
  if ("error" in started) return c.json({ error: started.error }, started.status);
  waitUntil(generateIdeas(started.place));
  return c.json({ ok: true });
});

app.post("/ideas/suggestions/:id{[0-9a-fA-F-]{36}}", async (c) => {
  const r = await parse(z.object({ key: z.string().min(1).max(200), state: z.enum(["new", "kept", "dismissed"]) }), await c.req.json());
  if ("error" in r) return c.json({ error: r.error }, 400);
  const row = await decideSuggestion(r.data.key, c.req.param("id"), r.data.state, c.get("user").id);
  return row ? c.json(row) : c.json({ error: "not found" }, 404);
});

app.get("/chat", async (c) => {
  const conv = await latestConversation(c.get("user").id);
  return c.json({ messages: await conversationForUi(conv.id) });
});

app.post("/chat/new", async (c) => {
  const conv = await newConversation(c.get("user").id);
  // Earlier chats are never shown again; don't keep them (or the files sent in them) around.
  waitUntil(purgeOldConversations(c.get("user").id, conv.id));
  return c.json({ ok: true });
});

// Files for Pip go to Anthropic's Files API; chat messages reference them by id.
app.post("/chat/files", async (c) => {
  if (!process.env.ANTHROPIC_API_KEY) return c.json({ error: "ANTHROPIC_API_KEY is not set on the server" }, 500);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return c.json({ error: "No file" }, 400);
  // Vercel caps request bodies at 4.5 MB.
  if (file.size > 4 * 1024 * 1024) return c.json({ error: "Files must be under 4 MB" }, 413);
  const kind = chatFileKind(file.type, file.name);
  if (!kind) return c.json({ error: "Images, PDFs and text files only" }, 415);
  return c.json(await uploadChatFile(file, kind));
});

app.post("/chat", async (c) => {
  const r = await parse(
    z
      .object({ text: z.string().trim().max(8000).default(""), files: z.array(chatFileSchema).max(10).default([]) })
      .refine((v) => v.text || v.files.length, "Message required"),
    await c.req.json(),
  );
  if ("error" in r) return c.json({ error: "Message required" }, 400);
  if (!process.env.ANTHROPIC_API_KEY) return c.json({ error: "ANTHROPIC_API_KEY is not set on the server" }, 500);
  const user = c.get("user");
  return streamSSE(c, async (stream) => {
    const emit = (e: object) => stream.writeSSE({ data: JSON.stringify(e) }).catch(() => {});
    try {
      await runChat(user, r.data.text, r.data.files, emit);
    } catch (err) {
      console.error("chat failed", err);
      await emit({ type: "error", message: "Pip hit a snag. Try again in a moment." });
    }
  });
});

export default app;
