// Data access shared by the REST routes and the agent's tools.
import { and, asc, desc, eq, gte, ilike, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db.js";
import {
  CURRENCIES,
  EXPENSE_CATEGORIES,
  ITEM_STATUSES,
  ITEM_TYPES,
  type Expense,
  type Item,
  type Trip,
} from "../shared/items.js";

const localDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/, "Use YYYY-MM-DD or YYYY-MM-DDTHH:mm");
const tz = z.string().refine((v) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}, "Unknown IANA time zone");
const money = z.union([z.string(), z.number()]).transform((v) => String(v).trim());
const nullable = <T extends z.ZodTypeAny>(s: T) => s.nullable().optional();
/**
 * A web link that's safe to put in an href: http(s) only, so a `javascript:` or `data:`
 * address can never be stored and later clicked. "booking.com/abc" becomes https://booking.com/abc.
 */
const webUrl = z
  .string()
  .trim()
  .max(1000)
  .transform((v) => (v && !/^[a-z][a-z0-9+.-]*:/i.test(v) ? `https://${v}` : v))
  .refine((v) => {
    if (v === "") return true;
    try {
      return ["https:", "http:"].includes(new URL(v).protocol);
    } catch {
      return false;
    }
  }, "Use a web address starting with https://");

export const itemInputSchema = z.object({
  type: z.enum(ITEM_TYPES),
  status: z.enum(ITEM_STATUSES).optional(),
  title: z.string().trim().min(1).max(200),
  startLocal: nullable(localDateTime),
  startTz: nullable(tz),
  endLocal: nullable(localDateTime),
  endTz: nullable(tz),
  allDay: z.boolean().optional(),
  ideaWeek: nullable(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  ideaPlace: nullable(z.string().trim().max(120)).describe("For an idea with no date: the town it belongs to"),
  locationName: nullable(z.string().max(300)),
  address: nullable(z.string().max(500)),
  confirmationCode: nullable(z.string().max(100)),
  bookingUrl: nullable(webUrl),
  notes: nullable(z.string().max(10000)),
  details: z.record(z.string().max(60), z.string().max(2000)).optional(),
  costAmount: nullable(money.refine((v) => v === "" || !Number.isNaN(Number(v)), "Not a number")),
  costCurrency: nullable(z.string().length(3)),
  paidBy: nullable(z.string().uuid()),
  bookedBy: nullable(z.string().uuid()),
  bookingPlatform: nullable(z.string().max(100)),
  bookingAccount: nullable(z.string().max(200)),
});
export const itemPatchSchema = itemInputSchema.partial();
export type ItemInputParsed = z.infer<typeof itemInputSchema>;

export const expenseInputSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(1).max(300),
  category: z.enum(EXPENSE_CATEGORIES),
  amount: money.refine((v) => !Number.isNaN(Number(v)) && v !== "", "Not a number"),
  currency: z.string().length(3),
  paidBy: nullable(z.string().uuid()),
});

export const tripPatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  homeCurrency: z.enum(CURRENCIES).optional(),
  destinations: z.string().trim().max(200).nullable().optional().transform((v) => (v === "" ? null : v)),
  passport: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullable().optional(),
  workWeekdays: z.boolean().optional(),
});

type ItemRow = typeof schema.items.$inferSelect;
type ExpenseRow = typeof schema.expenses.$inferSelect;

export function toItem(r: ItemRow): Item {
  return {
    id: r.id,
    type: r.type as Item["type"],
    status: r.status as Item["status"],
    title: r.title,
    startLocal: r.startLocal,
    startTz: r.startTz,
    endLocal: r.endLocal,
    endTz: r.endTz,
    allDay: r.allDay,
    ideaWeek: r.ideaWeek,
    ideaPlace: r.ideaPlace,
    locationName: r.locationName,
    address: r.address,
    confirmationCode: r.confirmationCode,
    bookingUrl: r.bookingUrl,
    notes: r.notes,
    details: r.details ?? {},
    costAmount: r.costAmount,
    costCurrency: r.costCurrency,
    paidBy: r.paidBy,
    bookedBy: r.bookedBy,
    bookingPlatform: r.bookingPlatform,
    bookingAccount: r.bookingAccount,
    createdBy: r.createdBy,
    updatedBy: r.updatedBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toExpense(r: ExpenseRow): Expense {
  return {
    id: r.id,
    date: r.date,
    description: r.description,
    category: r.category as Expense["category"],
    amount: r.amount,
    currency: r.currency,
    paidBy: r.paidBy,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
  };
}

function toTrip(r: typeof schema.trips.$inferSelect): Trip {
  return { id: r.id, name: r.name, startDate: r.startDate, endDate: r.endDate, homeCurrency: r.homeCurrency, destinations: r.destinations, passport: r.passport, workWeekdays: r.workWeekdays };
}

/** The app holds one trip for now; create it on first use. */
export async function getTrip(): Promise<Trip> {
  const existing = await db.query.trips.findFirst({ orderBy: asc(schema.trips.createdAt) });
  if (existing) return toTrip(existing);
  const [created] = await db
    .insert(schema.trips)
    .values({ name: "Our trip", startDate: new Date().toISOString().slice(0, 10), endDate: null, homeCurrency: "EUR" })
    .returning();
  return toTrip(created);
}

export async function updateTrip(patch: z.infer<typeof tripPatchSchema>): Promise<Trip> {
  const trip = await getTrip();
  const [row] = await db.update(schema.trips).set(patch).where(eq(schema.trips.id, trip.id)).returning();
  return toTrip(row);
}

/** Empty strings from forms mean "clear this field". */
function clean<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[k] = typeof v === "string" && v.trim() === "" ? null : v;
  }
  return out as T;
}

export type ItemFilters = {
  query?: string;
  type?: string;
  status?: string;
  from?: string;
  to?: string;
  unscheduled?: boolean;
};

export async function listItems(filters: ItemFilters = {}): Promise<Item[]> {
  const trip = await getTrip();
  const where: SQL[] = [eq(schema.items.tripId, trip.id)];
  if (filters.type) where.push(eq(schema.items.type, filters.type));
  if (filters.status) where.push(eq(schema.items.status, filters.status));
  if (filters.unscheduled) where.push(isNull(schema.items.startLocal));
  // Overlap with [from, to]: starts before `to` ends and ends after `from` starts
  if (filters.to) where.push(lte(schema.items.startLocal, `${filters.to}T23:59`));
  if (filters.from) {
    where.push(
      or(
        gte(schema.items.endLocal, filters.from),
        and(isNull(schema.items.endLocal), gte(schema.items.startLocal, filters.from)),
      )!,
    );
  }
  if (filters.query) {
    const q = `%${filters.query}%`;
    where.push(
      or(
        ilike(schema.items.title, q),
        ilike(schema.items.locationName, q),
        ilike(schema.items.address, q),
        ilike(schema.items.notes, q),
        ilike(schema.items.confirmationCode, q),
        sql`${schema.items.details}::text ilike ${q}`,
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.items)
    .where(and(...where))
    .orderBy(sql`${schema.items.startLocal} asc nulls last`, desc(schema.items.createdAt));
  return rows.map(toItem);
}

export async function getItem(id: string): Promise<Item | null> {
  const row = await db.query.items.findFirst({ where: eq(schema.items.id, id) });
  return row ? toItem(row) : null;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function createItem(input: ItemInputParsed, userId: string, exec: typeof db | Tx = db): Promise<Item> {
  const trip = await getTrip();
  const values = clean(input);
  const [row] = await exec
    .insert(schema.items)
    .values({
      ...values,
      status: values.status ?? (values.startLocal ? "planned" : "idea"),
      details: values.details ?? {},
      tripId: trip.id,
      createdBy: userId,
      updatedBy: userId,
    })
    .returning();
  return toItem(row);
}

export async function updateItem(
  id: string,
  patch: z.infer<typeof itemPatchSchema>,
  userId: string,
): Promise<Item | null> {
  const [row] = await db
    .update(schema.items)
    .set({ ...clean(patch), updatedBy: userId, updatedAt: new Date() })
    .where(eq(schema.items.id, id))
    .returning();
  return row ? toItem(row) : null;
}

export async function deleteItem(id: string): Promise<boolean> {
  const rows = await db.delete(schema.items).where(eq(schema.items.id, id)).returning({ id: schema.items.id });
  return rows.length > 0;
}

export async function listExpenses(): Promise<Expense[]> {
  const trip = await getTrip();
  const rows = await db
    .select()
    .from(schema.expenses)
    .where(eq(schema.expenses.tripId, trip.id))
    .orderBy(desc(schema.expenses.date), desc(schema.expenses.createdAt));
  return rows.map(toExpense);
}

export async function createExpense(input: z.infer<typeof expenseInputSchema>, userId: string) {
  const trip = await getTrip();
  const [row] = await db
    .insert(schema.expenses)
    .values({ ...clean(input), tripId: trip.id, createdBy: userId })
    .returning();
  return toExpense(row);
}

export async function updateExpense(id: string, patch: Partial<z.infer<typeof expenseInputSchema>>) {
  const [row] = await db.update(schema.expenses).set(clean(patch)).where(eq(schema.expenses.id, id)).returning();
  return row ? toExpense(row) : null;
}

export async function deleteExpense(id: string) {
  const rows = await db.delete(schema.expenses).where(eq(schema.expenses.id, id)).returning({ id: schema.expenses.id });
  return rows.length > 0;
}

export async function listUsers() {
  const rows = await db
    .select({ id: schema.users.id, email: schema.users.email, name: schema.users.name, color: schema.users.color })
    .from(schema.users)
    .orderBy(asc(schema.users.createdAt));
  return rows;
}
