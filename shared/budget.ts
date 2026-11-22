import { TYPE_META, type Expense, type ExpenseCategory, type Item } from "./items.js";

/** rates[X] = units of X per 1 unit of the home currency */
export type Rates = Record<string, number>;

export type SpendLine = {
  key: string;
  date: string | null;
  description: string;
  category: ExpenseCategory;
  amount: number;
  currency: string;
  amountHome: number | null;
  paidBy: string | null;
  itemId?: string;
  expenseId?: string;
};

export function toHome(amount: number, currency: string, home: string, rates: Rates | null): number | null {
  if (currency === home) return amount;
  const r = rates?.[currency];
  return r ? amount / r : null;
}

export function spendLines(items: Item[], expenses: Expense[], home: string, rates: Rates | null): SpendLine[] {
  const lines: SpendLine[] = [];
  for (const it of items) {
    if (!it.costAmount || it.status === "cancelled") continue;
    const amount = Number(it.costAmount);
    const currency = it.costCurrency ?? home;
    lines.push({
      key: `i:${it.id}`,
      date: it.startLocal?.slice(0, 10) ?? null,
      description: it.title,
      category: TYPE_META[it.type].category,
      amount,
      currency,
      amountHome: toHome(amount, currency, home, rates),
      paidBy: it.paidBy,
      itemId: it.id,
    });
  }
  for (const e of expenses) {
    const amount = Number(e.amount);
    lines.push({
      key: `e:${e.id}`,
      date: e.date,
      description: e.description,
      category: e.category,
      amount,
      currency: e.currency,
      amountHome: toHome(amount, e.currency, home, rates),
      paidBy: e.paidBy,
      expenseId: e.id,
    });
  }
  return lines.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

export function summarize(lines: SpendLine[]) {
  const byCategory: Record<string, number> = {};
  const byPayer: Record<string, number> = {};
  let total = 0;
  let unconverted = 0;
  for (const l of lines) {
    if (l.amountHome == null) {
      unconverted++;
      continue;
    }
    total += l.amountHome;
    byCategory[l.category] = (byCategory[l.category] ?? 0) + l.amountHome;
    const payer = l.paidBy ?? "unknown";
    byPayer[payer] = (byPayer[payer] ?? 0) + l.amountHome;
  }
  return { total, byCategory, byPayer, unconverted };
}
