import { useState } from "react";
import { Check, Copy, ExternalLink, MapPin, Pencil, Plus, Trash2, X } from "lucide-react";
import { DEADLINE_KINDS, DEADLINE_META, TYPE_META, type DeadlineKind, type Item } from "../../shared/items.js";
import { useBootstrap, useDeadlineActions, useDeadlines, useDeleteItem } from "../lib/api.js";
import { durationText, fmtDate, fmtMoney, mapsLinks, userName, whenText } from "../lib/format.js";
import { Avatar, Button, Input, Select, Sheet, StatusChip, TYPE_STYLE, TypeBadge, cx } from "./ui.js";
import { ItemForm, type ItemDraft } from "./ItemForm.js";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";


function CopyCode({ code }: { code: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(code).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
      className="inline-flex items-center gap-1.5 rounded-xl border-2 border-dashed border-ink/20 bg-white px-2.5 py-1 font-mono text-sm font-bold tracking-wider hover:border-coral"
      title="Copy"
    >
      {code}
      {done ? <Check size={14} className="text-[#276b4d]" /> : <Copy size={14} className="text-ink-faint" />}
    </button>
  );
}

/** The soonest open deadline, for the hover card. */
function NextDeadline({ itemId }: { itemId: string }) {
  const { data } = useDeadlines();
  const next = (data ?? []).filter((d) => d.itemId === itemId && d.status === "open").sort((a, b) => a.dueLocal.localeCompare(b.dueLocal))[0];
  if (!next) return null;
  return (
    <div className="flex items-center gap-2 rounded-2xl bg-coral-soft/60 px-3 py-1.5 text-sm font-semibold">
      <span>{DEADLINE_META[next.kind].emoji}</span>
      {next.kind === "other" ? (next.label ?? "Deadline") : DEADLINE_META[next.kind].label} · {fmtDate(next.dueLocal)}
    </div>
  );
}

/** "Mia's Booking.com · mia@example.com": whose account holds the booking. */
function BookedUnder({ item }: { item: Item }) {
  const { data: boot } = useBootstrap();
  const who = boot?.users.find((u) => u.id === item.bookedBy);
  const where = item.bookingPlatform;
  const label = who && where ? `${who.name}'s ${where}` : who ? `Booked by ${who.name}` : where ? `Booked on ${where}` : "Booked";
  return (
    <div className="flex items-center gap-2 text-sm">
      {who ? <Avatar name={who.name} color={who.color} size={22} /> : <span className="text-base">🔖</span>}
      <span className="min-w-0">
        <span className="font-semibold">{label}</span>
        {item.bookingAccount && <span className="block truncate text-xs text-ink-soft">{item.bookingAccount}</span>}
      </span>
    </div>
  );
}

/** The facts about an item, used in the hover card and the full sheet. */
export function ItemFacts({ item, compact }: { item: Item; compact?: boolean }) {
  const { data: boot } = useBootstrap();
  const meta = TYPE_META[item.type];
  const dur = durationText(item);
  const maps = mapsLinks(item);
  const filled = meta.details.filter((f) => item.details[f.key]);

  return (
    <div className="flex flex-col gap-3 text-[15px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <TypeBadge type={item.type} />
        <StatusChip status={item.status} />
      </div>
      <div>
        <div className="font-semibold">{whenText(item)}</div>
        {dur && <div className="text-sm text-ink-soft">{dur} total</div>}
      </div>
      {(item.locationName || item.address) && (
        <div className="flex items-start gap-1.5 text-ink-soft">
          <MapPin size={16} className="mt-0.5 shrink-0" />
          <div className="min-w-0">
            {item.locationName && <div className="font-semibold text-ink">{item.locationName}</div>}
            {item.address && <div className="text-sm">{item.address}</div>}
            {!compact && maps && (
              <span className="flex flex-wrap gap-x-3 text-sm font-bold">
                <a href={maps.primary} target="_blank" rel="noreferrer" className="text-coral hover:underline">
                  Open in Maps
                </a>
                {maps.google && (
                  <a href={maps.google} target="_blank" rel="noreferrer" className="text-ink-soft hover:underline">
                    Google Maps
                  </a>
                )}
              </span>
            )}
          </div>
        </div>
      )}
      {(item.bookedBy || item.bookingPlatform || item.bookingAccount) && (
        <BookedUnder item={item} />
      )}
      {compact && <NextDeadline itemId={item.id} />}
      {item.confirmationCode && (
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-ink-soft">Conf.</span>
          <CopyCode code={item.confirmationCode} />
        </div>
      )}
      {filled.length > 0 && (
        <dl className={cx("grid gap-x-4 gap-y-1.5 text-sm", compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-3")}>
          {filled.map((f) => (
            <div key={f.key} className="min-w-0">
              <dt className="text-xs font-bold uppercase tracking-wide text-ink-faint">{f.label}</dt>
              <dd className="truncate font-semibold">{item.details[f.key]}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.costAmount && (
        <div className="text-sm">
          <span className="font-bold">{fmtMoney(Number(item.costAmount), item.costCurrency ?? "EUR", 2)}</span>
        </div>
      )}
      {item.notes && (
        <p className={cx("whitespace-pre-wrap rounded-2xl bg-cream px-3 py-2 text-sm", compact && "line-clamp-3")}>{item.notes}</p>
      )}
      {!compact && item.bookingUrl && (
        <a
          href={item.bookingUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-sm font-bold text-coral hover:underline"
        >
          Booking page <ExternalLink size={14} />
        </a>
      )}
      {!compact && (
        <div className="text-xs text-ink-faint">
          Added by {userName(boot?.users, item.createdBy) ?? "someone"}
          {item.updatedBy && item.updatedBy !== item.createdBy && ` · edited by ${userName(boot?.users, item.updatedBy)}`}
        </div>
      )}
    </div>
  );
}

/** Cancellation cutoffs, payments and charges for one booking, with Done ticks. */
function ItemDeadlines({ item }: { item: Item }) {
  const { data: all } = useDeadlines();
  const { add, setStatus, remove } = useDeadlineActions();
  const online = useOnline();
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<DeadlineKind>("free_cancellation");
  const [date, setDate] = useState(item.startLocal?.slice(0, 10) ?? "");
  const [label, setLabel] = useState("");
  const list = (all ?? []).filter((d) => d.itemId === item.id).sort((a, b) => a.dueLocal.localeCompare(b.dueLocal));
  if (!list.length && !adding) {
    if (!online) return null;
    return (
      <button onClick={() => setAdding(true)} className="flex items-center gap-1 self-start text-sm font-bold text-ink-soft hover:text-coral">
        <Plus size={16} /> Add a deadline
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-bold uppercase tracking-wide text-ink-soft">Deadlines</div>
      {list.map((d) => {
        const done = d.status === "done";
        return (
          <div key={d.id} className="flex items-center gap-2 rounded-2xl bg-cream px-3 py-2 text-sm">
            <span>{DEADLINE_META[d.kind].emoji}</span>
            <span className={cx("min-w-0 flex-1", done && "text-ink-faint line-through")}>
              <span className="font-semibold">{d.kind === "other" ? (d.label ?? "Deadline") : DEADLINE_META[d.kind].label}</span>
              {d.kind !== "other" && d.label && <span className="text-ink-soft"> · {d.label}</span>}
              <span className="text-ink-soft"> · {fmtDate(d.dueLocal)}</span>
            </span>
            <button
              onClick={() => setStatus.mutate({ id: d.id, status: done ? "open" : "done" })}
              disabled={!online}
              title={online ? undefined : OFFLINE_HINT}
              className={cx("rounded-full px-2.5 py-1 text-xs font-bold", done ? "bg-[#e7f8ee] text-[#276b4d]" : "bg-white text-ink-soft hover:text-coral")}
            >
              {done ? "✓ Done" : "Mark done"}
            </button>
            {d.source !== "email" && online && (
              <button onClick={() => remove.mutate(d.id)} className="text-ink-faint hover:text-[#c2410c]" aria-label="Delete deadline">
                <X size={16} />
              </button>
            )}
          </div>
        );
      })}
      {adding ? (
        <form
          className="grid grid-cols-2 gap-2 rounded-2xl border border-line bg-white/70 p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!date) return;
            await add.mutateAsync({ itemId: item.id, kind, dueLocal: date, dueTz: item.startTz, label: label.trim() || null });
            setAdding(false);
            setLabel("");
          }}
        >
          <Select value={kind} onChange={(e) => setKind(e.target.value as DeadlineKind)} className="col-span-2 sm:col-span-1">
            {DEADLINE_KINDS.map((k) => (
              <option key={k} value={k}>
                {DEADLINE_META[k].label}
              </option>
            ))}
          </Select>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="col-span-2 sm:col-span-1" required />
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Note (optional), e.g. bank transfer" className="col-span-2" />
          <div className="col-span-2 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button needsNet size="sm" disabled={add.isPending}>
              Add
            </Button>
          </div>
        </form>
      ) : (
        online && (
          <button onClick={() => setAdding(true)} className="flex items-center gap-1 self-start text-sm font-bold text-ink-soft hover:text-coral">
            <Plus size={16} /> Add a deadline
          </button>
        )
      )}
    </div>
  );
}

/** View an item, or edit/create one. */
export function ItemSheet({
  item,
  draft,
  onClose,
}: {
  item?: Item | null;
  draft?: ItemDraft | null;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const del = useDeleteItem();
  const open = Boolean(item || draft);
  const showForm = Boolean(draft) || editing;

  const close = () => {
    setEditing(false);
    onClose();
  };

  const title = showForm ? (
    item ? "Edit" : "New plan"
  ) : item ? (
    <span className="flex items-center gap-2">
      <span className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-2xl text-lg", TYPE_STYLE[item.type])}>
        {TYPE_META[item.type].emoji}
      </span>
      <span className="truncate">{item.title}</span>
    </span>
  ) : null;

  return (
    <Sheet open={open} onClose={close} title={title} wide={showForm}>
      {showForm ? (
        <ItemForm initial={item ?? draft ?? {}} onSaved={close} onCancel={() => (item ? setEditing(false) : close())} />
      ) : item ? (
        <div className="flex flex-col gap-5">
          <ItemFacts item={item} />
          <ItemDeadlines item={item} />
          <div className="flex justify-between gap-2 border-t border-line pt-4">
            <Button needsNet
              variant="danger"
              size="sm"
              onClick={async () => {
                if (!confirm(`Delete “${item.title}”?`)) return;
                await del.mutateAsync(item.id);
                close();
              }}
            >
              <Trash2 size={16} /> Delete
            </Button>
            <Button needsNet size="sm" onClick={() => setEditing(true)}>
              <Pencil size={16} /> Edit
            </Button>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
