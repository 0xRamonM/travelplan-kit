import { useEffect, useMemo, useState } from "react";
import { countryName } from "../../shared/countries.js";
import { Bell, Check, ChevronDown, ExternalLink } from "lucide-react";
import { ENTRY_SHOWN_DAYS, DEADLINE_META, type Deadline, type Item } from "../../shared/items.js";
import { nightsBetween, timePart } from "../../shared/time.js";
import {
  useBootstrap,
  useChecklists,
  useDeadlineActions,
  useDeadlines,
  useItems,
  useMarkNotificationsRead,
  useNotifications,
  useToggleStep,
} from "../lib/api.js";
import { fmtDate, webHref } from "../lib/format.js";
import { pushState, type PushState } from "../lib/push.js";
import { useOnline } from "../lib/network.js";
import { ItemSheet } from "../components/ItemDetails.js";
import { Avatar, Empty, cx } from "../components/ui.js";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function relDays(days: number) {
  if (days < 0) return days === -1 ? "yesterday" : `${-days} days ago`;
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

export function deadlineLabel(d: Deadline) {
  return d.kind === "other" ? (d.label ?? DEADLINE_META.other.label) : d.label ? `${DEADLINE_META[d.kind].label} · ${d.label}` : DEADLINE_META[d.kind].label;
}

function DeadlineRow({ d, item, onOpen }: { d: Deadline; item: Item | undefined; onOpen: () => void }) {
  const { data: boot } = useBootstrap();
  const { setStatus } = useDeadlineActions();
  const online = useOnline();
  const days = nightsBetween(todayLocal(), d.dueLocal.slice(0, 10));
  const owner = boot?.users.find((u) => u.id === item?.bookedBy);
  const done = d.status === "done";
  const urgent = !done && days <= 1;
  return (
    <li className={cx("flex items-center gap-3 rounded-2xl border bg-card/80 p-3", urgent ? "border-coral/50" : "border-line", done && "opacity-60")}>
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-cream text-lg">{DEADLINE_META[d.kind].emoji}</span>
        <span className="min-w-0">
          <span className={cx("line-clamp-2 break-words font-semibold", done && "line-through")}>{deadlineLabel(d)}</span>
          <span className="block truncate text-sm text-ink-soft">{item?.title ?? "Booking"}</span>
          <span className={cx("block text-xs font-bold", urgent ? "text-danger" : "text-ink-soft")}>
            {fmtDate(d.dueLocal)}
            {timePart(d.dueLocal) && ` · ${timePart(d.dueLocal)}`} · {relDays(days)}
            {owner && item?.bookingPlatform && <span className="font-semibold text-ink-faint"> · {owner.name}'s {item.bookingPlatform}</span>}
          </span>
        </span>
      </button>
      {owner && <Avatar name={owner.name} color={owner.color} size={22} />}
      <button
        onClick={() => setStatus.mutate({ id: d.id, status: done ? "open" : "done" })}
        disabled={!online}
        className={cx(
          "grid h-9 w-9 disabled:opacity-40 shrink-0 place-items-center rounded-full border-2 transition",
          done ? "border-ok-line bg-ok-soft text-ok" : "border-line text-transparent hover:border-coral hover:text-coral",
        )}
        aria-label={done ? "Mark as not done" : "Mark as done"}
        title={done ? "Done (tap to undo)" : "Mark as done"}
      >
        <Check size={18} />
      </button>
    </li>
  );
}

function DevicePushBanner() {
  const [state, setState] = useState<PushState | null>(null);
  useEffect(() => {
    pushState().then(setState);
  }, []);
  if (!state || state === "on" || state === "unsupported") return null;
  return (
    <a href="#settings" className="flex items-center gap-3 rounded-3xl border border-dashed border-coral/50 bg-coral-soft/60 px-4 py-3">
      <Bell size={20} className="shrink-0 text-coral" />
      <span className="flex-1 text-sm font-semibold">
        {state === "needs-home-screen" ? "Add the app to your Home Screen to get reminders on this phone" : "Turn on reminders on this device"}
      </span>
      <span className="text-sm font-bold text-coral">Set up →</span>
    </a>
  );
}

export function AlertsTab() {
  const { data: boot } = useBootstrap();
  const { data: deadlines } = useDeadlines();
  const { data: checklists } = useChecklists();
  const { data: items } = useItems();
  const { data: notifications } = useNotifications();
  const markRead = useMarkNotificationsRead();
  const toggleStep = useToggleStep();
  const online = useOnline();
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [showReminders, setShowReminders] = useState(false);
  const today = todayLocal();
  const byId = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);

  const live = (deadlines ?? []).filter((d) => byId.get(d.itemId)?.status !== "cancelled");
  const open = live.filter((d) => d.status === "open").sort((a, b) => a.dueLocal.localeCompare(b.dueLocal));
  const done = live.filter((d) => d.status === "done");
  const upcomingChecklists = (checklists ?? []).filter((c) => c.arrivalLocal >= today && nightsBetween(today, c.arrivalLocal) <= ENTRY_SHOWN_DAYS);
  const hasUnread = notifications?.some((n) => !n.readAt);

  // Opening the Alerts tab counts as reading the feed.
  useEffect(() => {
    if (hasUnread) markRead.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUnread]);

  const me = boot?.me.id;

  return (
    <div className="flex flex-col gap-6">
      <DevicePushBanner />

      <section className="flex flex-col gap-3">
        <h3 className="font-display text-lg font-semibold">Deadlines</h3>
        {open.length === 0 ? (
          <p className="rounded-2xl bg-paper/70 px-4 py-3 text-sm text-ink-soft">
            Nothing due. Cancellation cutoffs and payment dates from forwarded bookings show up here.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {open.map((d) => (
              <DeadlineRow key={d.id} d={d} item={byId.get(d.itemId)} onOpen={() => setOpenItem(d.itemId)} />
            ))}
          </ul>
        )}
        {done.length > 0 && (
          <>
            <button onClick={() => setShowDone((v) => !v)} className="flex items-center gap-1 self-start text-sm font-bold text-ink-soft">
              Done ({done.length}) <ChevronDown size={16} className={cx("transition", showDone && "rotate-180")} />
            </button>
            {showDone && (
              <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                {done.map((d) => (
                  <DeadlineRow key={d.id} d={d} item={byId.get(d.itemId)} onOpen={() => setOpenItem(d.itemId)} />
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="font-display text-lg font-semibold">Entry requirements</h3>
        {upcomingChecklists.length === 0 ? (
          <p className="rounded-2xl bg-paper/70 px-4 py-3 text-sm text-ink-soft">
            About 45 days before each flight into a new country, its visa and arrival-card steps appear here.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {upcomingChecklists.map((c) => {
              const days = nightsBetween(today, c.arrivalLocal);
              return (
                <article key={c.id} className="flex flex-col gap-3 rounded-3xl border border-line bg-paper p-4 shadow-soft">
                  <header>
                    <div className="font-display text-lg font-semibold">{/^[A-Z]{2}$/.test(c.country) ? countryName(c.country) : c.country}</div>
                    <div className="text-sm font-semibold text-ink-soft">
                      Landing {fmtDate(c.arrivalLocal)} · {relDays(days)}
                    </div>
                  </header>
                  {c.summary && !/^up to date\.?$/i.test(c.summary.trim()) && (
                    <p className="rounded-2xl bg-cream px-3 py-2 text-sm">{c.summary}</p>
                  )}
                  <ul className="flex flex-col gap-2">
                    {c.steps.map((s) => {
                      const doneBy = c.done[s.id] ?? [];
                      const notYet = s.opensOn && s.opensOn > today;
                      return (
                        <li key={s.id} className="flex items-center gap-3 rounded-2xl bg-card/80 p-3">
                          <div className="min-w-0 flex-1">
                            <a href={webHref(s.url) ?? undefined} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold hover:text-coral">
                              {s.label} <ExternalLink size={14} className="shrink-0 text-ink-faint" />
                            </a>
                            <div className="text-xs text-ink-soft">
                              {notYet ? `Opens ${fmtDate(s.opensOn!)}. ` : ""}
                              {s.note}
                            </div>
                          </div>
                          <div className="flex shrink-0 gap-1">
                            {boot?.users.map((u) => {
                              const ticked = doneBy.includes(u.id);
                              const mine = u.id === me;
                              return (
                                <button
                                  key={u.id}
                                  disabled={!mine || !online}
                                  onClick={() => toggleStep.mutate({ id: c.id, stepId: s.id })}
                                  title={`${u.name}: ${ticked ? "done" : "not yet"}${mine ? " (tap to change)" : ""}`}
                                  className={cx(
                                    "relative grid h-8 w-8 place-items-center rounded-full border-2 font-display text-xs font-semibold transition",
                                    ticked ? "border-ok-line text-pastel-ink" : "border-dashed border-ink-faint opacity-60",
                                    mine && "hover:scale-105",
                                  )}
                                  style={{ background: ticked ? u.color : undefined }}
                                >
                                  {ticked ? <Check size={14} /> : u.name.slice(0, 1)}
                                </button>
                              );
                            })}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h3>
          <button
            onClick={() => setShowReminders((v) => !v)}
            aria-expanded={showReminders}
            className="flex items-center gap-1 font-display text-lg font-semibold"
          >
            Recent reminders{notifications?.length ? ` (${Math.min(notifications.length, 20)})` : ""}
            <ChevronDown size={18} className={cx("text-ink-soft transition", showReminders && "rotate-180")} />
          </button>
        </h3>
        {!showReminders ? null : !notifications?.length ? (
          <Empty emoji="🔔" title="No reminders yet">
            They arrive around 9:00 your time, a few days before anything is due.
          </Empty>
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-3xl bg-paper shadow-soft">
            {notifications.slice(0, 20).map((n) => (
              <li key={n.id}>
                <button
                  onClick={() => n.itemId && byId.has(n.itemId) && setOpenItem(n.itemId)}
                  className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-cream/60"
                >
                  <span className={cx("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-coral")} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{n.title}</span>
                    <span className="block text-sm text-ink-soft">{n.body}</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-faint">
                    {new Date(n.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ItemSheet item={openItem ? (byId.get(openItem) ?? null) : null} onClose={() => setOpenItem(null)} />
    </div>
  );
}
