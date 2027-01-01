// Shared between the web app and the API. No relative imports in this folder,
// so it resolves the same way under Vite and Node.

export const ITEM_TYPES = ["flight", "hotel", "car", "activity", "food", "transport", "note"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_STATUSES = ["idea", "planned", "booked", "cancelled"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const EXPENSE_CATEGORIES = [
  "flights",
  "stays",
  "car",
  "activities",
  "food",
  "transport",
  "shopping",
  "other",
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export type DetailField = { key: string; label: string; placeholder?: string };

export type TypeMeta = {
  label: string;
  emoji: string;
  category: ExpenseCategory;
  allDayByDefault: boolean;
  startLabel: string;
  endLabel: string;
  details: DetailField[];
};

export const TYPE_META: Record<ItemType, TypeMeta> = {
  flight: {
    label: "Flight",
    emoji: "✈️",
    category: "flights",
    allDayByDefault: false,
    startLabel: "Departs",
    endLabel: "Arrives",
    details: [
      { key: "airline", label: "Airline", placeholder: "Air New Zealand" },
      { key: "flightNumber", label: "Flight no.", placeholder: "NZ99" },
      { key: "from", label: "From", placeholder: "AKL" },
      { key: "to", label: "To", placeholder: "NRT" },
      { key: "terminal", label: "Terminal" },
      { key: "seats", label: "Seats", placeholder: "32A, 32B" },
      { key: "baggage", label: "Baggage", placeholder: "2 × 23kg" },
    ],
  },
  hotel: {
    label: "Stay",
    emoji: "🏨",
    category: "stays",
    allDayByDefault: true,
    startLabel: "Check-in",
    endLabel: "Check-out",
    details: [
      { key: "city", label: "Town or city", placeholder: "Queenstown" },
      { key: "checkInTime", label: "Check-in time", placeholder: "15:00" },
      { key: "checkOutTime", label: "Check-out time", placeholder: "11:00" },
      { key: "room", label: "Room" },
      { key: "phone", label: "Phone" },
    ],
  },
  car: {
    label: "Car rental",
    emoji: "🚗",
    category: "car",
    allDayByDefault: false,
    startLabel: "Pick-up",
    endLabel: "Drop-off",
    details: [
      { key: "company", label: "Company", placeholder: "Jucy" },
      { key: "pickupLocation", label: "Pick-up location" },
      { key: "dropoffLocation", label: "Drop-off location" },
      { key: "vehicle", label: "Vehicle", placeholder: "Campervan" },
      { key: "insurance", label: "Insurance" },
    ],
  },
  activity: {
    label: "Activity",
    emoji: "🎟️",
    category: "activities",
    allDayByDefault: false,
    startLabel: "Starts",
    endLabel: "Ends",
    details: [
      { key: "meetingPoint", label: "Meeting point" },
      { key: "operator", label: "Operator" },
    ],
  },
  food: {
    label: "Food",
    emoji: "🍜",
    category: "food",
    allDayByDefault: false,
    startLabel: "Time",
    endLabel: "Until",
    details: [{ key: "partySize", label: "Party size" }],
  },
  transport: {
    label: "Train / bus / ferry",
    emoji: "🚆",
    category: "transport",
    allDayByDefault: false,
    startLabel: "Departs",
    endLabel: "Arrives",
    details: [
      { key: "operator", label: "Operator", placeholder: "JR" },
      { key: "from", label: "From" },
      { key: "to", label: "To" },
      { key: "seats", label: "Seats / car" },
    ],
  },
  note: {
    label: "Note",
    emoji: "📝",
    category: "other",
    allDayByDefault: true,
    startLabel: "Date",
    endLabel: "Until",
    details: [],
  },
};

export const STATUS_LABEL: Record<ItemStatus, string> = {
  idea: "Idea",
  planned: "Planned",
  booked: "Booked",
  cancelled: "Cancelled",
};

export const CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  flights: "Flights",
  stays: "Stays",
  car: "Car",
  activities: "Activities",
  food: "Food & drink",
  transport: "Transport",
  shopping: "Shopping",
  other: "Other",
};

export const CATEGORY_EMOJI: Record<ExpenseCategory, string> = {
  flights: "✈️",
  stays: "🏨",
  car: "🚗",
  activities: "🎟️",
  food: "🍜",
  transport: "🚆",
  shopping: "🛍️",
  other: "🧺",
};

export const CURRENCIES = ["EUR", "USD", "NZD", "AUD", "JPY", "PHP", "GBP"] as const;

export const COMMON_TIMEZONES = [
  { tz: "Pacific/Auckland", label: "New Zealand" },
  { tz: "Australia/Sydney", label: "Sydney / Melbourne" },
  { tz: "Australia/Brisbane", label: "Brisbane" },
  { tz: "Australia/Adelaide", label: "Adelaide" },
  { tz: "Australia/Darwin", label: "Darwin" },
  { tz: "Australia/Perth", label: "Perth" },
  { tz: "Asia/Tokyo", label: "Japan" },
  { tz: "Asia/Manila", label: "Philippines" },
  { tz: "Europe/Madrid", label: "Madrid" },
  { tz: "UTC", label: "UTC" },
];

/** Local wall-clock datetime "YYYY-MM-DDTHH:mm" or date "YYYY-MM-DD". */
export type LocalDateTime = string;

export type Item = {
  id: string;
  type: ItemType;
  status: ItemStatus;
  title: string;
  startLocal: LocalDateTime | null;
  startTz: string | null;
  endLocal: LocalDateTime | null;
  endTz: string | null;
  allDay: boolean;
  /** Ideas only: first day of the trip week it belongs to (YYYY-MM-DD) */
  /** Older ideas were filed by week; new ones use ideaPlace */
  ideaWeek: string | null;
  /** For unscheduled ideas: the town they belong to (shared/places.ts) */
  ideaPlace: string | null;
  locationName: string | null;
  address: string | null;
  confirmationCode: string | null;
  bookingUrl: string | null;
  notes: string | null;
  details: Record<string, string>;
  costAmount: string | null;
  costCurrency: string | null;
  paidBy: string | null;
  /** Whose booking it is (user id), where it was made, and the account email */
  bookedBy: string | null;
  bookingPlatform: string | null;
  bookingAccount: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ItemInput = Partial<Omit<Item, "id" | "createdBy" | "updatedBy" | "createdAt" | "updatedAt">> & {
  type?: ItemType;
  title?: string;
};

export type Expense = {
  id: string;
  date: string;
  description: string;
  category: ExpenseCategory;
  amount: string;
  currency: string;
  paidBy: string | null;
  createdBy: string | null;
  createdAt: string;
};

export type User = { id: string; email: string; name: string; color: string };
export type Me = User & { tz: string | null; notifyPrefs: Record<string, boolean> };

export type Trip = {
  id: string;
  name: string;
  startDate: string;
  endDate: string | null;
  homeCurrency: string;
  destinations: string | null;
  passport: string | null;
  /** Working Monday to Friday while travelling: days are only free at the weekend */
  workWeekdays: boolean;
};

export type InboxStatus = "processing" | "pending" | "done" | "failed" | "ignored" | "notice" | "archived";

/** A forwarded booking email and the items proposed from it. */
export type InboxEmail = {
  id: string;
  fromAddress: string;
  userId: string | null;
  subject: string | null;
  receivedAt: string;
  status: InboxStatus;
  error: string | null;
  summary: string | null;
  preview: string;
  attachments: { filename: string | null; contentType: string }[];
  // Bookings are added automatically; `action` says what happened on the calendar
  proposals: { item: ItemInput; state: "pending" | "approved" | "dismissed"; itemId: string | null; action?: "added" | "updated" | "cancelled" }[];
  linkedItemIds: string[];
  // Open alerts this email ticked off
  resolved: { label: string; userIds: string[]; evidence: string; undone: boolean }[];
};

// ---- Deadline radar ----

export const DEADLINE_KINDS = ["free_cancellation", "payment_due", "deposit_due", "auto_charge", "other"] as const;
export type DeadlineKind = (typeof DEADLINE_KINDS)[number];

export const DEADLINE_META: Record<DeadlineKind, { label: string; emoji: string }> = {
  free_cancellation: { label: "Free cancellation ends", emoji: "↩️" },
  payment_due: { label: "Payment due", emoji: "💳" },
  deposit_due: { label: "Deposit due", emoji: "🏦" },
  auto_charge: { label: "Card charged", emoji: "💸" },
  other: { label: "Deadline", emoji: "⏰" },
};

export type Deadline = {
  id: string;
  itemId: string;
  kind: DeadlineKind;
  dueLocal: string;
  dueTz: string | null;
  label: string | null;
  status: "open" | "done";
  doneBy: string | null;
  doneAt: string | null;
  source: "email" | "manual" | "pip";
};

export const NOTIFY_CATEGORIES = [
  { id: "deadlines", label: "Deadlines", hint: "Free cancellation, payments, deposits and card charges: 3 days, 1 day and the morning of" },
  { id: "entry", label: "Entry requirements", hint: "Visas and travel permits 30, 14 and 7 days ahead, then daily until you tick them; arrival cards when they open" },
  { id: "checkin", label: "Flight check-in", hint: "The day before each flight" },
  { id: "gaps", label: "Nights without a stay", hint: "Only for the coming week: 7 days and 1 day before" },
  { id: "diary", label: "Diary", hint: "Around 8 in the evening, only if nobody has added that day yet" },
] as const;
export type NotifyCategory = (typeof NOTIFY_CATEGORIES)[number]["id"];

export type AppNotification = {
  id: string;
  kind: NotifyCategory | "test";
  title: string;
  body: string;
  url: string | null;
  itemId: string | null;
  readAt: string | null;
  createdAt: string;
};

export type ChecklistStep = { id: string; kind: "visa" | "arrival"; label: string; url: string; note: string | null; opensOn: string | null };

/** The Alerts tab lists a country from this many days before landing. */
export const ENTRY_SHOWN_DAYS = 45;

export type Checklist = {
  id: string;
  country: string;
  arrivalLocal: string;
  itemId: string | null;
  steps: ChecklistStep[];
  done: Record<string, string[]>;
  summary: string | null;
};
