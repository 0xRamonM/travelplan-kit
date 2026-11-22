import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  CATEGORY_EMOJI,
  CATEGORY_LABEL,
  CURRENCIES,
  EXPENSE_CATEGORIES,
  type Expense,
  type ExpenseCategory,
  type User,
} from "../../shared/items.js";
import { spendLines, summarize, type SpendLine } from "../../shared/budget.js";
import { useBootstrap, useDeleteExpense, useExpenses, useItems, useRates, useSaveExpense, useSaveItem } from "../lib/api.js";
import { fmtDate, fmtMoney } from "../lib/format.js";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";

import { Avatar, Button, Empty, Field, Input, Select, Sheet, cx } from "../components/ui.js";
import { ItemSheet } from "../components/ItemDetails.js";

const CAT_COLOR: Record<ExpenseCategory, string> = {
  flights: "#9fd2ef",
  stays: "#cbb9f0",
  car: "#ffc39f",
  activities: "#a9e2c2",
  food: "#ffe38a",
  transport: "#ffb8ca",
  shopping: "#f5c6e8",
  other: "#d9cfc1",
};

function ExpenseForm({ initial, onDone }: { initial?: Expense; onDone: () => void }) {
  const { data: boot } = useBootstrap();
  const save = useSaveExpense();
  const del = useDeleteExpense();
  const [date, setDate] = useState(initial?.date ?? new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState(initial?.description ?? "");
  const [category, setCategory] = useState<ExpenseCategory>(initial?.category ?? "food");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [currency, setCurrency] = useState(initial?.currency ?? boot?.trip.homeCurrency ?? "EUR");
  const [paidBy, setPaidBy] = useState(initial?.paidBy ?? boot?.me.id ?? "");
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!description.trim() || !amount) return setError("Add what it was and how much");
        try {
          await save.mutateAsync({
            id: initial?.id,
            data: { date, description, category, amount: String(amount), currency, paidBy: paidBy || null },
          });
          onDone();
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not save");
        }
      }}
    >
      <Field label="What">
        <Input autoFocus value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ramen in Shinjuku" />
      </Field>
      <div className="flex flex-wrap gap-2">
        {EXPENSE_CATEGORIES.map((c) => (
          <button
            type="button"
            key={c}
            onClick={() => setCategory(c)}
            className={cx(
              "rounded-full border px-3 py-1.5 text-sm font-bold transition",
              c === category ? "border-ink/20 text-ink" : "border-line bg-white text-ink-soft",
            )}
            style={c === category ? { background: CAT_COLOR[c] } : undefined}
          >
            {CATEGORY_EMOJI[c]} {CATEGORY_LABEL[c]}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-3">
        <Field label="Amount">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Currency">
          <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {Array.from(new Set([currency, ...CURRENCIES])).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Field>
        <Field label="Date">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Paid by">
          <Select value={paidBy} onChange={(e) => setPaidBy(e.target.value)}>
            <option value="">—</option>
            {boot?.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {error && <div className="rounded-2xl bg-[#fff1ea] px-4 py-2.5 text-sm font-semibold text-[#c2410c]">{error}</div>}
      <div className="flex justify-between gap-2 pt-2">
        {initial ? (
          <Button needsNet
            type="button"
            variant="danger"
            size="sm"
            onClick={async () => {
              if (!confirm("Delete this expense?")) return;
              await del.mutateAsync(initial.id);
              onDone();
            }}
          >
            <Trash2 size={16} /> Delete
          </Button>
        ) : (
          <span />
        )}
        <Button needsNet type="submit" disabled={save.isPending}>
          {initial ? "Save" : "Log it"}
        </Button>
      </div>
    </form>
  );
}

/** Tap to cycle who paid for a line: nobody → each of us → nobody. */
function PayerToggle({ line, payer }: { line: SpendLine; payer: User | undefined }) {
  const { data: boot } = useBootstrap();
  const saveItem = useSaveItem();
  const saveExpense = useSaveExpense();
  const users = boot?.users ?? [];
  const online = useOnline();
  const next = () => {
    const i = users.findIndex((u) => u.id === line.paidBy);
    const paidBy = i + 1 < users.length ? users[i + 1].id : null;
    if (line.itemId) saveItem.mutate({ id: line.itemId, data: { paidBy } });
    else if (line.expenseId) saveExpense.mutate({ id: line.expenseId, data: { paidBy } });
  };
  return (
    <button
      onClick={next}
      disabled={!online}
      title={!online ? OFFLINE_HINT : payer ? `Paid by ${payer.name} (tap to change)` : "Who paid? (tap to set)"}
      className="shrink-0"
    >
      {payer ? (
        <Avatar name={payer.name} color={payer.color} size={24} />
      ) : (
        <span className="grid h-6 w-6 place-items-center rounded-full border-2 border-dashed border-ink-faint text-[11px] text-ink-faint">?</span>
      )}
    </button>
  );
}

export function BudgetPage() {
  const { data: boot } = useBootstrap();
  const { data: items } = useItems();
  const { data: expenses } = useExpenses();
  const { data: rates } = useRates();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const [showPayers, setShowPayers] = useState(false);

  const home = boot?.trip.homeCurrency ?? "EUR";
  const lines = useMemo(
    () => spendLines(items ?? [], expenses ?? [], home, rates?.rates ?? null),
    [items, expenses, home, rates],
  );
  const s = summarize(lines);
  const cats = EXPENSE_CATEGORIES.filter((c) => s.byCategory[c]).sort((a, b) => s.byCategory[b] - s.byCategory[a]);

  const openLine = (l: SpendLine) => {
    if (l.expenseId) setEditing(expenses?.find((e) => e.id === l.expenseId) ?? null);
    else if (l.itemId) setOpenItemId(l.itemId);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="squiggle inline-block font-display text-2xl font-semibold">Budget</h2>
          <p className="mt-1 text-sm text-ink-soft">Booking costs from the calendar plus everything else we log here.</p>
        </div>
        <Button needsNet onClick={() => setAdding(true)}>
          <Plus size={18} /> Expense
        </Button>
      </div>

      <div className="rounded-[28px] bg-paper p-5 shadow-soft">
          <div className="text-xs font-bold uppercase tracking-wide text-ink-soft">Spent so far</div>
          <div className="font-display text-4xl font-semibold">{fmtMoney(s.total, home)}</div>
          {s.unconverted > 0 && (
            <div className="mt-1 text-xs text-ink-faint">{s.unconverted} lines left out: no exchange rate right now</div>
          )}
          {cats.length > 0 && (
            <>
              <div className="mt-4 flex h-4 overflow-hidden rounded-full bg-cream">
                {cats.map((c) => (
                  <div key={c} style={{ width: `${(s.byCategory[c] / s.total) * 100}%`, background: CAT_COLOR[c] }} title={CATEGORY_LABEL[c]} />
                ))}
              </div>
              <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                {cats.map((c) => (
                  <li key={c} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <span className="h-3 w-3 rounded-full" style={{ background: CAT_COLOR[c] }} />
                      {CATEGORY_LABEL[c]}
                    </span>
                    <span className="font-bold">{fmtMoney(s.byCategory[c], home)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>


      {lines.length === 0 ? (
        <Empty emoji="🐷" title="Nothing spent yet">
          Add a cost to a booking on the calendar, or log an expense here.
        </Empty>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-[28px] bg-paper shadow-soft">
          {lines.map((l) => {
            const payer = boot?.users.find((u) => u.id === l.paidBy);
            return (
              <li key={l.key} className="flex items-center pr-3 hover:bg-cream/60">
                <button onClick={() => openLine(l)} className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl text-lg" style={{ background: CAT_COLOR[l.category] }}>
                    {CATEGORY_EMOJI[l.category]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{l.description}</div>
                    <div className="text-xs text-ink-soft">
                      {l.date ? fmtDate(l.date) : "No date"} · {CATEGORY_LABEL[l.category]}
                      {l.itemId && " · from calendar"}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-bold">{fmtMoney(l.amount, l.currency, 2)}</div>
                    {l.currency !== home && l.amountHome != null && (
                      <div className="text-xs text-ink-faint">≈ {fmtMoney(l.amountHome, home)}</div>
                    )}
                  </div>
                </button>
                <PayerToggle line={l} payer={payer} />
              </li>
            );
          })}
        </ul>
      )}

      {lines.length > 0 && (
        <div className="flex flex-col items-center gap-2">
          <button onClick={() => setShowPayers((v) => !v)} className="text-sm font-bold text-ink-soft hover:text-ink">
            Who paid what {showPayers ? "▴" : "▾"}
          </button>
          {showPayers && (
            <div className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm">
              {boot?.users.map((u) => (
                <span key={u.id} className="flex items-center gap-2">
                  <Avatar name={u.name} color={u.color} size={22} />
                  {u.name} <strong>{fmtMoney(s.byPayer[u.id] ?? 0, home)}</strong>
                </span>
              ))}
              {s.byPayer.unknown ? <span className="text-ink-soft">Not set {fmtMoney(s.byPayer.unknown, home)}</span> : null}
            </div>
          )}
        </div>
      )}

      <Sheet open={adding || Boolean(editing)} onClose={() => (setAdding(false), setEditing(null))} title={editing ? "Edit expense" : "Log an expense"}>
        <ExpenseForm key={editing?.id ?? "new"} initial={editing ?? undefined} onDone={() => (setAdding(false), setEditing(null))} />
      </Sheet>
      <ItemSheet item={items?.find((i) => i.id === openItemId) ?? null} onClose={() => setOpenItemId(null)} />
    </div>
  );
}
