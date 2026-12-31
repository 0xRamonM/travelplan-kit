import { z } from "zod";
import { memoryLabel, runMemory } from "./memory.js";
import type Anthropic from "@anthropic-ai/sdk";
import {
  createExpense,
  createItem,
  deleteItem,
  expenseInputSchema,
  getItem,
  getTrip,
  itemInputSchema,
  itemPatchSchema,
  listExpenses,
  listItems,
  listUsers,
  updateItem,
} from "../data.js";
import { getRates } from "../rates.js";
import { addDeadline, deadlineInputSchema, listDeadlines, markChecklistStep, setDeadlineStatus } from "../notify/store.js";
import { entryStatus, sentReminders } from "../notify/overview.js";
import { spendLines, summarize } from "../../shared/budget.js";
import { ITEM_STATUSES, ITEM_TYPES, type Item } from "../../shared/items.js";

type ToolCtx = {
  userId: string;
  /** This turn has read a web page or an attached file: text the travellers didn't write. */
  readOutsideText?: boolean;
};

type ToolDef<S extends z.ZodTypeAny> = {
  name: string;
  description: string;
  schema: S;
  /** true when the tool changes data, so the UI knows to refresh */
  mutates: boolean;
  label: (input: z.infer<S>) => string;
  run: (input: z.infer<S>, ctx: ToolCtx) => Promise<unknown>;
};

const def = <S extends z.ZodTypeAny>(d: ToolDef<S>) => d;

// Compact form for listings so a whole six-month itinerary stays small.
function brief(it: Item) {
  return {
    id: it.id,
    type: it.type,
    status: it.status,
    title: it.title,
    start: it.startLocal ? `${it.startLocal}${it.startTz ? ` ${it.startTz}` : ""}` : null,
    end: it.endLocal ? `${it.endLocal}${it.endTz ? ` ${it.endTz}` : ""}` : null,
    location: it.locationName ?? undefined,
    confirmation: it.confirmationCode ?? undefined,
    cost: it.costAmount ? `${it.costAmount} ${it.costCurrency ?? ""}`.trim() : undefined,
  };
}

const searchSchema = z.object({
  query: z.string().optional().describe("Free text matched against title, location, notes, confirmation code and details"),
  type: z.enum(ITEM_TYPES).optional(),
  status: z.enum(ITEM_STATUSES).optional(),
  from: z.string().optional().describe("YYYY-MM-DD; items overlapping this date or later"),
  to: z.string().optional().describe("YYYY-MM-DD; items starting on or before this date"),
  unscheduled: z.boolean().optional().describe("Only items without a date (the ideas list)"),
});

export const TOOLS = [
  def({
    name: "search_items",
    description:
      "Search the trip itinerary (flights, stays, car rentals, activities, food, transport, notes). Call with no filters to get every item in compact form. Use get_item for full details.",
    schema: searchSchema,
    mutates: false,
    label: (i) => (i.query ? `Searching for “${i.query}”` : "Looking through the itinerary"),
    run: async (input) => {
      const items = await listItems(input);
      return { count: items.length, items: items.map(brief) };
    },
  }),
  def({
    name: "get_item",
    description: "Get every field of one itinerary item, including notes and type-specific details.",
    schema: z.object({ id: z.string().uuid() }),
    mutates: false,
    label: () => "Opening an item",
    run: async ({ id }) => (await getItem(id)) ?? { error: "not found" },
  }),
  def({
    name: "create_item",
    description:
      "Add an item to the itinerary. Times are local wall-clock 'YYYY-MM-DDTHH:mm' with an IANA zone per end (a flight's start uses the departure zone and its end the arrival zone). Stays and notes are all-day: use 'YYYY-MM-DD' with allDay true, check-out date as endLocal. Omit dates to save it as an idea. Put type-specific facts (flight number, airline, seats, check-in time...) in details.",
    schema: itemInputSchema,
    mutates: true,
    label: (i) => `Adding “${i.title}”`,
    run: async (input, ctx) => brief(await createItem(input, ctx.userId)),
  }),
  def({
    name: "update_item",
    description: "Change fields of an existing item. Only send the fields that change; send null to clear one.",
    schema: z.object({ id: z.string().uuid(), changes: itemPatchSchema }),
    mutates: true,
    label: () => "Updating an item",
    run: async ({ id, changes }, ctx) => {
      const updated = await updateItem(id, changes, ctx.userId);
      return updated ? brief(updated) : { error: "not found" };
    },
  }),
  def({
    name: "delete_item",
    description: "Permanently delete an item. Only call this after the user has clearly confirmed which item to delete.",
    schema: z.object({ id: z.string().uuid() }),
    mutates: true,
    label: () => "Deleting an item",
    run: async ({ id }, ctx) => {
      // A page or document can carry text written to trick the model. Deleting is the one
      // thing that can't be undone, so it never happens in a turn that read outside text.
      if (ctx.readOutsideText) {
        return { deleted: false, error: "Not deleted. This turn read a web page or an attachment, so ask the user to confirm in a new message which item to delete, then delete it." };
      }
      return { deleted: await deleteItem(id) };
    },
  }),
  def({
    name: "list_deadlines",
    description: "All deadlines (free-cancellation cutoffs, payments, deposits, automatic card charges) with their item, date and open/done status.",
    schema: z.object({}),
    mutates: false,
    label: () => "Checking deadlines",
    run: async () => {
      const [deadlines, items] = await Promise.all([listDeadlines(), listItems()]);
      const titles = new Map(items.map((i) => [i.id, i.title]));
      return deadlines.map((d) => ({ id: d.id, item: titles.get(d.itemId), itemId: d.itemId, kind: d.kind, due: d.dueLocal, label: d.label, status: d.status }));
    },
  }),
  def({
    name: "add_deadline",
    description: "Add a dated action to a booking: free_cancellation (last free-cancel moment), payment_due, deposit_due, auto_charge (card charged automatically) or other (give a short label). Never use it for visas, travel permits or arrival cards that are already on the entry checklists: those have their own reminders. Reminders go out 3 days, 1 day and the morning of.",
    schema: deadlineInputSchema,
    mutates: true,
    label: () => "Adding a deadline",
    run: async (input) => addDeadline(input, "pip"),
  }),
  def({
    name: "set_deadline_status",
    description: "Mark a deadline done (paid, decided to keep the booking...) or open again. Done stops its reminders.",
    schema: z.object({ id: z.string().uuid(), status: z.enum(["open", "done"]) }),
    mutates: true,
    label: (i) => (i.status === "done" ? "Marking a deadline done" : "Reopening a deadline"),
    run: async ({ id, status }, ctx) => (await setDeadlineStatus(id, status, ctx.userId)) ?? { error: "not found" },
  }),
  def({
    name: "entry_requirements",
    description:
      "The app's own visa, travel permit and arrival-card checklists for each upcoming country: official link, when it opens, days until the flight, who has done each step and who hasn't. The app creates them from the flights. Forwarding an approval email to the trip inbox ticks them off too.",
    schema: z.object({}),
    mutates: false,
    label: () => "Checking entry requirements",
    run: async (_input, ctx) => entryStatus(ctx.userId),
  }),
  def({
    name: "set_entry_step",
    description:
      "Tick an entry requirement as done, or untick it. Only tick it when the person says they have it or have filled it in. Ticking stops that person's reminders.",
    schema: z.object({
      checklistId: z.string().uuid(),
      stepId: z.string().max(60),
      done: z.boolean(),
      travellerIds: z.array(z.string().uuid()).min(1).describe("Who it applies to"),
    }),
    mutates: true,
    label: (i) => (i.done ? "Ticking off an entry requirement" : "Reopening an entry requirement"),
    run: async ({ checklistId, stepId, done, travellerIds }) => {
      const known = new Set((await listUsers()).map((u) => u.id));
      if (travellerIds.some((id) => !known.has(id))) return { error: "unknown traveller id" };
      return (await markChecklistStep(checklistId, stepId, travellerIds, done)) ?? { error: "not found" };
    },
  }),
  def({
    name: "sent_reminders",
    description:
      "The reminders the app has really sent to the person you're talking with, newest first, whether each reached a phone, and whether notifications are set up. Always check this before saying whether they were warned about something.",
    schema: z.object({}),
    mutates: false,
    label: () => "Checking the reminders sent",
    run: async (_input, ctx) => sentReminders(ctx.userId),
  }),
  def({
    name: "spending_summary",
    description:
      "Trip spending so far: totals in the home currency by category and by who paid, plus every line. Includes item costs and standalone expenses.",
    schema: z.object({}),
    mutates: false,
    label: () => "Adding up the spending",
    run: async () => {
      const [trip, items, expenses, users] = await Promise.all([getTrip(), listItems(), listExpenses(), listUsers()]);
      const rates = await getRates(trip.homeCurrency);
      const lines = spendLines(items, expenses, trip.homeCurrency, rates);
      const s = summarize(lines);
      const names = Object.fromEntries(users.map((u) => [u.id, u.name]));
      return {
        homeCurrency: trip.homeCurrency,
        total: Math.round(s.total),
        byCategory: Object.fromEntries(Object.entries(s.byCategory).map(([k, v]) => [k, Math.round(v)])),
        byPayer: Object.fromEntries(Object.entries(s.byPayer).map(([k, v]) => [names[k] ?? k, Math.round(v)])),
        linesWithoutRate: s.unconverted,
        lines: lines.map((l) => ({
          date: l.date,
          description: l.description,
          category: l.category,
          amount: `${l.amount} ${l.currency}`,
          paidBy: l.paidBy ? names[l.paidBy] : null,
        })),
      };
    },
  }),
  def({
    name: "add_expense",
    description:
      "Log spending that is not an itinerary item (meals, SIM cards, souvenirs, tips). For a booking that is on the calendar, set costAmount on the item instead.",
    schema: expenseInputSchema,
    mutates: true,
    label: (i) => `Logging ${i.amount} ${i.currency}`,
    run: async (input, ctx) => createExpense(input, ctx.userId),
  }),
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

export function toolDefinitions(): Anthropic.Beta.BetaToolUnion[] {
  const custom = TOOLS.map((t) => {
    const { $schema: _ignored, ...schema } = z.toJSONSchema(t.schema, { io: "input" }) as Record<string, unknown>;
    return {
      name: t.name,
      description: t.description,
      input_schema: schema as Anthropic.Beta.BetaTool.InputSchema,
      eager_input_streaming: true,
    } satisfies Anthropic.Beta.BetaTool;
  });
  return [...custom, { type: "web_search_20260209", name: "web_search", max_uses: 5 }, { type: "web_fetch_20260209", name: "web_fetch", max_uses: 5 }, { type: "memory_20250818", name: "memory" }];
}

export function toolLabel(name: string, input: unknown): string {
  if (name === "memory") return memoryLabel(input);
  const t = byName.get(name);
  if (!t) return name;
  const parsed = t.schema.safeParse(input);
  return parsed.success ? t.label(parsed.data as never) : t.name;
}

export async function runTool(name: string, input: unknown, ctx: ToolCtx) {
  if (name === "memory") {
    const m = await runMemory(input, ctx.userId);
    return { ok: m.ok, mutates: false, result: m.text };
  }
  const t = byName.get(name);
  if (!t) return { ok: false, mutates: false, result: { error: `unknown tool ${name}` } };
  // With eager input streaming the API does not validate inputs, so we do.
  const parsed = t.schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, mutates: false, result: { error: "invalid input", issues: z.treeifyError(parsed.error) } };
  }
  try {
    return { ok: true, mutates: t.mutates, result: await t.run(parsed.data as never, ctx) };
  } catch (err) {
    console.error(`tool ${name} failed`, err);
    return { ok: false, mutates: false, result: { error: err instanceof Error ? err.message : "tool failed" } };
  }
}
