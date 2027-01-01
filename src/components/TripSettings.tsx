import { useState } from "react";
import { CURRENCIES, type Trip } from "../../shared/items.js";
import { ALL_COUNTRIES } from "../../shared/countries.js";
import { useSaveTrip } from "../lib/api.js";
import { Button, Field, Input, Select } from "./ui.js";

export function TripSettings({ trip, onDone, onLogout }: { trip: Trip; onDone: () => void; onLogout: () => void }) {
  const save = useSaveTrip();
  const [name, setName] = useState(trip.name);
  const [startDate, setStartDate] = useState(trip.startDate);
  const [endDate, setEndDate] = useState(trip.endDate ?? "");
  const [homeCurrency, setHomeCurrency] = useState(trip.homeCurrency);
  const [destinations, setDestinations] = useState(trip.destinations ?? "");
  const [passport, setPassport] = useState(trip.passport ?? "");
  const [workWeekdays, setWorkWeekdays] = useState(trip.workWeekdays);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync({ name, startDate, endDate: endDate || null, homeCurrency, destinations: destinations || null, passport: passport || null, workWeekdays });
        onDone();
      }}
    >
      <Field label="Trip name">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Starts">
          <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <Field label="Ends" hint="Leave empty if open-ended">
          <Input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
        </Field>
      </div>
      <Field label="Where to" hint="Helps Pip and the email reader, e.g. “Japan and South Korea”.">
        <Input value={destinations} placeholder="Countries or regions" onChange={(e) => setDestinations(e.target.value)} />
      </Field>
      <Field label="Passport" hint="Used for the entry and visa checklists. Your home country is skipped.">
        <Select value={passport} onChange={(e) => setPassport(e.target.value)}>
          <option value="">Not set</option>
          {ALL_COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.flag} {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <label className="flex items-center gap-2.5 text-sm font-semibold">
        <input type="checkbox" checked={workWeekdays} onChange={(e) => setWorkWeekdays(e.target.checked)} className="h-4 w-4 accent-coral" />
        We work Monday to Friday
      </label>
      <Field label="Home currency" hint="Totals on the budget page are shown in this currency.">
        <Select value={homeCurrency} onChange={(e) => setHomeCurrency(e.target.value)}>
          {CURRENCIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </Select>
      </Field>
      <div className="flex justify-between gap-2 pt-2">
        <Button type="button" variant="ghost" size="sm" onClick={onLogout}>
          Sign out
        </Button>
        <Button needsNet type="submit" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
