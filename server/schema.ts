import type { Suggestion } from "../shared/places.js";
import {
  bigint,
  bigserial,
  type AnyPgColumn,
  customType,
  primaryKey,
  integer,
  unique,
  boolean,
  date,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  color: text("color").notNull().default("#F7B7C8"),
  passwordHash: text("password_hash").notNull(),
  // The phone's time zone, reported by the app; reminders go out at 9:00 there
  tz: text("tz"),
  // Which reminder categories this person wants (missing key = on)
  notifyPrefs: jsonb("notify_prefs").$type<Record<string, boolean>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  // sha256 of the cookie token, so a DB leak does not leak live sessions
  id: text("id").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // The passkey this device unlocks with. Removing the passkey ends its sessions.
  passkeyId: text("passkey_id").references((): AnyPgColumn => passkeys.id, { onDelete: "cascade" }),
  // Signed by the next Face ID approval, then replaced, so an approval works once
  challenge: text("challenge"),
  // Once the account has a passkey, data is only served until this time; using the app extends it
  unlockedUntil: timestamp("unlocked_until", { withTimezone: true }),
  // Last Face ID approval or password, for changes that ask for a fresh one
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
});

// Face ID, Touch ID or fingerprint, one row per passkey (synced between one person's Apple devices).
export const passkeys = pgTable(
  "passkeys",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    publicKey: text("public_key").notNull(),
    counter: bigint("counter", { mode: "number" }).notNull().default(0),
    // Which app keeps it, e.g. Apple Passwords (its AAGUID)
    provider: text("provider"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    // Documents: this passkey's key pair. The private half is sealed by Face ID on the phone.
    docPublicKey: text("doc_public_key"),
    docPrivateKey: text("doc_private_key"),
    // The vault key, encrypted to docPublicKey by whoever approved. Null: no access.
    vaultKey: text("vault_key"),
    // This passkey's public key, sealed with the vault key: proof that a member approved it.
    // Checked before the vault key is replaced, so a row added by other means gets nothing.
    vaultCert: text("vault_cert"),
    accessRequestedAt: timestamp("access_requested_at", { withTimezone: true }),
    accessApprovedAt: timestamp("access_approved_at", { withTimezone: true }),
    accessApprovedBy: uuid("access_approved_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("passkeys_user").on(t.userId)],
);

// Challenges for signing in with Face ID, before there is a session. Short-lived, used once.
export const loginChallenges = pgTable("login_challenges", {
  challenge: text("challenge").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const loginFailures = pgTable(
  "login_failures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    // Where the attempt came from, so one address can't hammer many logins
    ip: text("ip"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("login_failures_email_at").on(t.email, t.at), index("login_failures_ip_at").on(t.ip, t.at)],
);

export const trips = pgTable("trips", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  startDate: date("start_date").notNull(),
  // null while we don't know when we're coming home
  endDate: date("end_date"),
  homeCurrency: text("home_currency").notNull().default("EUR"),
  // Free text for prompts, e.g. "Japan and South Korea"
  destinations: text("destinations"),
  // ISO country code of the travellers' passports, e.g. "ES"; drives entry checklists
  passport: text("passport"),
  // Working Monday to Friday while travelling; decides how much free time a place has
  workWeekdays: boolean("work_weekdays").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const items = pgTable(
  "items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    status: text("status").notNull().default("planned"),
    title: text("title").notNull(),
    // Local wall-clock "YYYY-MM-DDTHH:mm" (or "YYYY-MM-DD" when all-day) + IANA zone
    startLocal: text("start_local"),
    startTz: text("start_tz"),
    endLocal: text("end_local"),
    endTz: text("end_tz"),
    allDay: boolean("all_day").notNull().default(false),
    // For unscheduled ideas: first day of the trip week it belongs to
    ideaWeek: date("idea_week"),
    // ...or, since ideas are filed by place, the town it belongs to
    ideaPlace: text("idea_place"),
    locationName: text("location_name"),
    address: text("address"),
    confirmationCode: text("confirmation_code"),
    bookingUrl: text("booking_url"),
    notes: text("notes"),
    details: jsonb("details").$type<Record<string, string>>().notNull().default({}),
    costAmount: numeric("cost_amount", { precision: 12, scale: 2 }),
    costCurrency: text("cost_currency"),
    paidBy: uuid("paid_by").references(() => users.id, { onDelete: "set null" }),
    // Whose booking it is and where it lives: e.g. Mia, Booking.com, her Gmail
    bookedBy: uuid("booked_by").references(() => users.id, { onDelete: "set null" }),
    bookingPlatform: text("booking_platform"),
    bookingAccount: text("booking_account"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("items_trip_start").on(t.tripId, t.startLocal)],
);

// Spending that is not a calendar item (meals, SIM cards, souvenirs...)
export const expenses = pgTable("expenses", {
  id: uuid("id").primaryKey().defaultRandom(),
  tripId: uuid("trip_id")
    .notNull()
    .references(() => trips.id, { onDelete: "cascade" }),
  date: date("date").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  currency: text("currency").notNull(),
  paidBy: uuid("paid_by").references(() => users.id, { onDelete: "set null" }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const chatConversations = pgTable("chat_conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    // insertion order; created_at can tie when two rows are written together
    seq: bigserial("seq", { mode: "number" }).notNull(),
    role: text("role").notNull(),
    // Anthropic content blocks, stored verbatim so history replays append-only
    content: jsonb("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chat_messages_conv").on(t.conversationId, t.seq)],
);

// Booking confirmations forwarded to the inbound address (Resend Inbound).
// Each one is turned into proposed items that wait in the Inbox for approval.
export const inboundEmails = pgTable(
  "inbound_emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Resend's email_id; unique so webhook retries don't create duplicates
    resendEmailId: text("resend_email_id").notNull().unique(),
    fromAddress: text("from_address").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    subject: text("subject"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    // Raw content as fetched from Resend's Receiving API
    text: text("text"),
    html: text("html"),
    headers: jsonb("headers").$type<Record<string, string>>(),
    attachments: jsonb("attachments")
      .$type<{ id: string; filename: string | null; contentType: string; size: number | null }[]>()
      .notNull()
      .default([]),
    // processing → pending (waiting for review) → done; or failed / ignored (no booking); archived = hidden
    status: text("status").notNull().default("processing"),
    error: text("error"),
    // Model output, kept as returned
    extracted: jsonb("extracted"),
    // One entry per extracted booking: the proposal, edited on approve, and its state
    proposals: jsonb("proposals")
      .$type<{ item: Record<string, unknown>; state: "pending" | "approved" | "dismissed"; itemId: string | null; action?: "added" | "updated" | "cancelled" }[]>()
      .notNull()
      .default([]),
    linkedItemIds: uuid("linked_item_ids").array().notNull().default([]),
    // Open alerts this email settled (visa approved, payment made), each undoable
    resolved: jsonb("resolved")
      .$type<{ kind: "entry" | "deadline"; id: string; stepId: string | null; label: string; userIds: string[]; evidence: string; undone?: boolean }[]>()
      .notNull()
      .default([]),
    // 1 = deadlines extracted (older emails are back-filled), 2 = also checked against open alerts
    deadlinesVersion: integer("deadlines_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("inbound_emails_status").on(t.status, t.receivedAt)],
);

// Cancellation cutoffs, payment due dates, deposits and automatic charges
export const deadlines = pgTable(
  "deadlines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    // free_cancellation | payment_due | deposit_due | auto_charge | other
    kind: text("kind").notNull(),
    // Local wall-clock "YYYY-MM-DDTHH:mm" or "YYYY-MM-DD" at the booking's place
    dueLocal: text("due_local").notNull(),
    dueTz: text("due_tz"),
    label: text("label"),
    status: text("status").notNull().default("open"),
    doneBy: uuid("done_by").references(() => users.id, { onDelete: "set null" }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    // email | manual | pip
    source: text("source").notNull().default("manual"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deadlines_item").on(t.itemId), index("deadlines_due").on(t.status, t.dueLocal)],
);

// One row per device that turned on notifications
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
});

// Each person's notification feed. `key` makes every reminder happen once.
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    // In-app link to open, e.g. "/#inbox"
    url: text("url"),
    itemId: uuid("item_id").references(() => items.id, { onDelete: "set null" }),
    readAt: timestamp("read_at", { withTimezone: true }),
    pushedAt: timestamp("pushed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("notifications_user_key").on(t.userId, t.key), index("notifications_user_created").on(t.userId, t.createdAt)],
);

// Entry requirements for one arrival in a country (visa waiver, arrival cards)
export const checklists = pgTable("checklists", {
  id: uuid("id").primaryKey().defaultRandom(),
  // e.g. "entry:JP:2027-03-02"; one checklist per country arrival
  key: text("key").notNull().unique(),
  country: text("country").notNull(),
  arrivalLocal: text("arrival_local").notNull(),
  itemId: uuid("item_id").references(() => items.id, { onDelete: "set null" }),
  steps: jsonb("steps")
    .$type<{ id: string; kind: "visa" | "arrival"; label: string; url: string; note: string | null; opensOn: string | null }[]>()
    .notNull()
    .default([]),
  // stepId → ids of the people who've done it
  done: jsonb("done").$type<Record<string, string[]>>().notNull().default({}),
  // Short web-checked note on current rules for the travellers' passport
  summary: text("summary"),
  summaryAt: timestamp("summary_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Pip's long-term memory: small text files under /memories, shared by everyone on the trip
export const pipMemories = pgTable("pip_memories", {
  id: uuid("id").primaryKey().defaultRandom(),
  path: text("path").notNull().unique(),
  content: text("content").notNull().default(""),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Pip's suggestions for a place, waiting to be kept or dismissed. One row per town.
export const placeIdeas = pgTable("place_ideas", {
  // Lower case, no accents (placeKey)
  key: text("key").primaryKey(),
  place: text("place").notNull(),
  // running | ready | failed
  status: text("status").notNull(),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  suggestions: jsonb("suggestions").$type<Suggestion[]>().notNull().default([]),
});

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

// Documents (passports, insurance). Everything here is encrypted on the phone before it is
// sent (src/lib/vault.ts): the server never sees a key, a name or a page.
export const documentVault = pgTable("document_vault", {
  id: uuid("id").primaryKey(),
  // Always 1, and unique: there is one vault per trip app
  singleton: integer("singleton").notNull().default(1).unique(),
  // Goes up each time the vault key is replaced (after someone's access is removed)
  version: integer("version").notNull().default(1),
  // Someone lost access: the next person to open Documents replaces the key
  rotate: boolean("rotate").notNull().default(false),
  // sha256 of a value only someone who unlocked the vault can compute; needed for every change
  proofHash: text("proof_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const documents = pgTable("documents", {
  id: uuid("id").primaryKey(),
  vaultId: uuid("vault_id")
    .notNull()
    .references(() => documentVault.id, { onDelete: "cascade" }),
  // This document's own key, encrypted with the vault key
  key: text("key").notNull(),
  // Encrypted JSON: title, kind, whose it is, note, file name and type
  meta: text("meta").notNull(),
  // Encrypted file size in bytes, and how many parts it was uploaded in
  size: integer("size").notNull(),
  parts: integer("parts").notNull(),
  // False until every part has arrived
  ready: boolean("ready").notNull().default(false),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const documentParts = pgTable(
  "document_parts",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    part: integer("part").notNull(),
    data: bytea("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.part] })],
);

// ---- Diary (server/diary.ts) ----

/** What each person typed for a day. */
export const diaryNotes = pgTable(
  "diary_notes",
  {
    day: date("day").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.day, t.userId] })],
);

/** Photos and voice notes. The files are in private storage (server/files.ts), named by id. */
export const diaryMedia = pgTable(
  "diary_media",
  {
    // Chosen by the phone, so sending the same one twice adds it once
    id: uuid("id").primaryKey(),
    day: date("day").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    type: text("type").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    seconds: integer("seconds"),
    peaks: jsonb("peaks").$type<number[]>().notNull().default([]),
    // A small copy of a photo, for the wall
    small: bytea("small"),
    state: text("state").notNull().default("ready"),
    attempts: integer("attempts").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    transcript: text("transcript"),
    text: text("text").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("diary_media_day").on(t.day)],
);
