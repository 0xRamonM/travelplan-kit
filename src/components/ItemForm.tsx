import { useMemo, useState } from "react";
import {
  COMMON_TIMEZONES,
  CURRENCIES,
  ITEM_STATUSES,
  ITEM_TYPES,
  STATUS_LABEL,
  TYPE_META,
  type Item,
  type ItemInput,
  type ItemStatus,
  type ItemType,
} from "../../shared/items.js";
import { datePart, timePart } from "../../shared/time.js";
import { ANYWHERE, placeKey, tripPlaces } from "../../shared/places.js";
import { useBootstrap, useItems, useSaveItem } from "../lib/api.js";
import { browserTz } from "../lib/format.js";
import { Button, Field, Input, Select, Textarea, TYPE_STYLE, cx } from "./ui.js";

export type ItemDraft = Partial<Item> & { type?: ItemType };

const LAST_TZ_KEY = "tp:lastTz";
const lastTz = () => {
  try {
    return localStorage.getItem(LAST_TZ_KEY) || browserTz();
  } catch {
    return browserTz();
  }
};

const ALL_TZ: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf("timeZone");
  } catch {
    return COMMON_TIMEZONES.map((t) => t.tz);
  }
})();

function TzInput({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  return (
    <>
      <Input list={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Pacific/Auckland" />
      <datalist id={id}>
        {COMMON_TIMEZONES.map((t) => (
          <option key={t.tz} value={t.tz}>
            {t.label}
          </option>
        ))}
        {ALL_TZ.filter((t) => !COMMON_TIMEZONES.some((c) => c.tz === t)).map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </>
  );
}

export function ItemForm({
  initial,
  onSaved,
  onCancel,
  onSubmit,
  submitLabel,
}: {
  initial: ItemDraft;
  onSaved: (item: Item) => void;
  onCancel: () => void;
  /** Replaces the default create/update call, e.g. approving an Inbox proposal. */
  onSubmit?: (data: ItemInput) => Promise<Item>;
  submitLabel?: string;
}) {
  const { data: boot } = useBootstrap();
  const save = useSaveItem();
  const [submitting, setSubmitting] = useState(false);
  const isNew = !initial.id;
  const defaultTz = initial.startTz ?? lastTz();

  const [type, setType] = useState<ItemType>(initial.type ?? "activity");
  const [status, setStatus] = useState<ItemStatus>(initial.status ?? (initial.startLocal ? "planned" : "idea"));
  const [title, setTitle] = useState(initial.title ?? "");
  const [allDay, setAllDay] = useState(initial.allDay ?? TYPE_META[initial.type ?? "activity"].allDayByDefault);
  const [startDate, setStartDate] = useState(datePart(initial.startLocal) ?? "");
  const [startTime, setStartTime] = useState(timePart(initial.startLocal) ?? "");
  const [startTz, setStartTz] = useState(defaultTz);
  const [endDate, setEndDate] = useState(datePart(initial.endLocal) ?? "");
  const [endTime, setEndTime] = useState(timePart(initial.endLocal) ?? "");
  const [endTz, setEndTz] = useState(initial.endTz ?? defaultTz);
  const [locationName, setLocationName] = useState(initial.locationName ?? "");
  const [address, setAddress] = useState(initial.address ?? "");
  const [confirmationCode, setConfirmationCode] = useState(initial.confirmationCode ?? "");
  const [bookingUrl, setBookingUrl] = useState(initial.bookingUrl ?? "");
  const [notes, setNotes] = useState(initial.notes ?? "");
  const { data: allItems } = useItems();
  const places = useMemo(() => tripPlaces(allItems ?? []), [allItems]);
  const [ideaPlace, setIdeaPlace] = useState<string | null>(initial.ideaPlace ?? null);
  const [bookedBy, setBookedBy] = useState(initial.bookedBy ?? "");
  const [bookingPlatform, setBookingPlatform] = useState(initial.bookingPlatform ?? "");
  const [bookingAccount, setBookingAccount] = useState(initial.bookingAccount ?? "");
  const [details, setDetails] = useState<Record<string, string>>(initial.details ?? {});
  const [costAmount, setCostAmount] = useState(initial.costAmount ?? "");
  const [costCurrency, setCostCurrency] = useState(initial.costCurrency ?? boot?.trip.homeCurrency ?? "EUR");
  const [error, setError] = useState<string | null>(null);

  const meta = TYPE_META[type];
  const crossesZones = type === "flight";
  const currencies = useMemo(
    () => Array.from(new Set([...(boot ? [boot.trip.homeCurrency] : []), ...CURRENCIES, costCurrency])),
    [boot, costCurrency],
  );

  function pickType(t: ItemType) {
    setType(t);
    if (isNew) setAllDay(TYPE_META[t].allDayByDefault);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) return setError("Give it a name");
    if (endDate && !startDate) return setError("Add a start date too");
    const join = (d: string, t: string) => (d ? (allDay || !t ? d : `${d}T${t}`) : null);
    const startLocal = join(startDate, startTime);
    const endLocal = join(endDate, endTime);
    if (startLocal && endLocal && !crossesZones && endLocal < startLocal) return setError("The end is before the start");

    const data: ItemInput = {
      type,
      status: !startLocal && status !== "cancelled" ? "idea" : status === "idea" && startLocal ? "planned" : status,
      title: title.trim(),
      allDay,
      ideaWeek: startLocal || ideaPlace ? null : (initial.ideaWeek ?? null),
      ideaPlace: startLocal ? null : ideaPlace,
      bookedBy: bookedBy || null,
      bookingPlatform,
      bookingAccount,
      startLocal,
      startTz: startLocal ? startTz || null : null,
      endLocal,
      endTz: endLocal ? (crossesZones ? endTz : startTz) || null : null,
      locationName,
      address,
      confirmationCode,
      bookingUrl,
      notes,
      details: Object.fromEntries(Object.entries(details).filter(([, v]) => v.trim())),
      costAmount: costAmount.toString().trim() || null,
      costCurrency: costAmount.toString().trim() ? costCurrency : null,
    };
    setSubmitting(true);
    try {
      const saved = onSubmit ? await onSubmit(data) : await save.mutateAsync({ id: initial.id, data });
      try {
        if (startTz) localStorage.setItem(LAST_TZ_KEY, startTz);
      } catch {
        /* storage unavailable */
      }
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-2">
        {ITEM_TYPES.map((t) => (
          <button
            type="button"
            key={t}
            onClick={() => pickType(t)}
            className={cx(
              "rounded-full px-3 py-1.5 text-sm font-bold transition",
              t === type ? cx(TYPE_STYLE[t], "ring-2 ring-ink/15") : "bg-card text-ink-soft border border-line hover:bg-cream",
            )}
          >
            {TYPE_META[t].emoji} {TYPE_META[t].label}
          </button>
        ))}
      </div>

      <Field label="Name">
        <Input
          autoFocus={isNew}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={type === "flight" ? "Auckland → Tokyo" : type === "hotel" ? "Ryokan in Kyoto" : "What is it?"}
        />
      </Field>

      <div className="rounded-3xl border border-line bg-card/60 p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="font-display font-semibold">When</span>
          <label className="flex items-center gap-2 text-sm font-semibold text-ink-soft">
            <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} className="accent-coral" />
            All day
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={meta.startLabel}>
            <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </Field>
          {!allDay && (
            <Field label="Time">
              <Input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </Field>
          )}
          <Field label={meta.endLabel}>
            <Input type="date" value={endDate} min={startDate || undefined} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
          {!allDay && (
            <Field label="Time">
              <Input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </Field>
          )}
          {!allDay && (
            <Field label={crossesZones ? "Departure time zone" : "Time zone"} className={crossesZones ? "" : "col-span-2"}>
              <TzInput id="tz-start" value={startTz} onChange={setStartTz} />
            </Field>
          )}
          {!allDay && crossesZones && (
            <Field label="Arrival time zone">
              <TzInput id="tz-end" value={endTz} onChange={setEndTz} />
            </Field>
          )}
        </div>
        {!startDate && boot && (
          <div className="mt-3 flex flex-col gap-2">
            <p className="text-xs text-ink-soft">No date? It goes in the ideas. Pick the place it's for.</p>
            <Select value={ideaPlace ?? ""} onChange={(e) => setIdeaPlace(e.target.value || null)}>
              <option value="">{initial.id ? "Work it out from the place" : "Pick a place"}</option>
              {ideaPlace && ideaPlace !== ANYWHERE && !places.some((p) => p.key === placeKey(ideaPlace)) && <option value={ideaPlace}>{ideaPlace}</option>}
              {places.map((p) => (
                <option key={p.key} value={p.name}>
                  {p.name}
                </option>
              ))}
              <option value={ANYWHERE}>Anywhere</option>
            </Select>
          </div>
        )}
      </div>

      {meta.details.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          {meta.details.map((f) => (
            <Field key={f.key} label={f.label}>
              <Input
                value={details[f.key] ?? ""}
                placeholder={f.placeholder}
                onChange={(e) => setDetails((d) => ({ ...d, [f.key]: e.target.value }))}
              />
            </Field>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Place">
          <Input value={locationName} onChange={(e) => setLocationName(e.target.value)} placeholder="Queenstown" />
        </Field>
        <Field label="Confirmation code">
          <Input value={confirmationCode} onChange={(e) => setConfirmationCode(e.target.value)} placeholder="ABC123" />
        </Field>
        <Field label="Address" className="col-span-2">
          <Input value={address} onChange={(e) => setAddress(e.target.value)} />
        </Field>
        <Field label="Booking link" className="col-span-2">
          <Input value={bookingUrl} onChange={(e) => setBookingUrl(e.target.value)} placeholder="https://" />
        </Field>
        <Field label="Booked by">
          <Select value={bookedBy} onChange={(e) => setBookedBy(e.target.value)}>
            <option value="">—</option>
            {boot?.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Booked on">
          <Input value={bookingPlatform} onChange={(e) => setBookingPlatform(e.target.value)} placeholder="Booking.com" />
        </Field>
        <Field label="Account email" className="col-span-2">
          <Input type="email" value={bookingAccount} onChange={(e) => setBookingAccount(e.target.value)} placeholder="Which login has this booking" />
        </Field>
      </div>

      <div className="rounded-3xl border border-line bg-card/60 p-4">
        <div className="mb-3 font-display font-semibold">Cost</div>
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <Field label="Amount">
            <Input inputMode="decimal" value={costAmount} onChange={(e) => setCostAmount(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Currency">
            <Select value={costCurrency} onChange={(e) => setCostCurrency(e.target.value)}>
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Status" className="col-span-2 sm:col-span-1">
          <Select value={status} onChange={(e) => setStatus(e.target.value as ItemStatus)}>
            {ITEM_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <Field label="Notes">
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything worth remembering" />
      </Field>

      {error && <div className="rounded-2xl bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger">{error}</div>}

      <div className="sticky bottom-0 -mx-5 flex justify-end gap-2 border-t border-line bg-paper/95 px-5 pt-3 backdrop-blur">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button needsNet type="submit" disabled={submitting}>
          {submitting ? "Saving…" : (submitLabel ?? (isNew ? "Add to trip" : "Save"))}
        </Button>
      </div>
    </form>
  );
}
