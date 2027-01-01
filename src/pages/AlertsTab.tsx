import { useEffect, useMemo, useState, type ReactNode } from "react";
import { countryName } from "../../shared/countries.js";
import { Bell, Check, ChevronDown, ExternalLink } from "lucide-react";
import { buildAlerts, deadlineAction, stepAction, type Alert } from "../../shared/alerts.js";
import { DEADLINE_META, type DeadlineKind } from "../../shared/items.js";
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
import { fmtDate, fmtMoney, webHref } from "../lib/format.js";
import { pushState, type PushState } from "../lib/push.js";
import { useOnline } from "../lib/network.js";
import { ItemSheet } from "../components/ItemDetails.js";
import { Empty, cx } from "../components/ui.js";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function relDays(days: number) {
  if (days < 0) return days === -1 ? "yesterday" : `${-days} days ago`;
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

const pill = "inline-flex min-h-8 w-full items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-bold transition active:scale-[0.97]";

/** One to-do: what, when, and a button that takes you there. Tap the text for more. */
function Row({ emoji, title, meta, urgent, done, onOpen, expanded, link, action, children }: {
  emoji: string;
  title: string;
  meta: string;
  urgent?: boolean;
  done?: boolean;
  onOpen: () => void;
  expanded?: boolean;
  link?: { label: string; href: string | null } | null;
  action?: { label: string; onClick: () => void } | null;
  children?: ReactNode;
}) {
  const online = useOnline();
  return (
    <li className={cx("rounded-2xl border bg-card/80 px-3 py-2", urgent ? "border-coral/50" : "border-line", done && "opacity-60")}>
      <div className="flex items-center gap-2.5">
        <button onClick={onOpen} aria-expanded={expanded} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
          <span className="shrink-0 text-lg">{emoji}</span>
          <span className="min-w-0">
            <span className={cx("line-clamp-2 break-words text-[15px] font-semibold leading-snug", done && "line-through")}>{title}</span>
            <span className={cx("mt-0.5 block text-xs font-semibold", urgent ? "text-danger" : "text-ink-soft")}>{meta}</span>
          </span>
        </button>
        <div className={cx("flex w-[6.75rem] shrink-0 flex-col", !link && !action && "hidden")}>
          {link &&
            (link.href ? (
              <a href={link.href} target="_blank" rel="noopener noreferrer" className={cx(pill, "bg-coral text-white hover:brightness-105")}>
                {link.label} <ExternalLink size={12} className="shrink-0" />
              </a>
            ) : (
              <button onClick={onOpen} className={cx(pill, "border border-line bg-card hover:bg-cream")}>
                {link.label}
              </button>
            ))}
          {action && (
            <button onClick={action.onClick} disabled={!online} className={cx(pill, "text-ink-soft hover:bg-cream hover:text-ink disabled:opacity-40")}>
              {!action.label.startsWith("Undo") && <Check size={13} className="shrink-0" />} {action.label}
            </button>
          )}
        </div>
      </div>
      {children}
    </li>
  );
}

// The button that settles each kind, in the words of what you did.
const SETTLE: Record<DeadlineKind, string> = {
  free_cancellation: "Keep it",
  payment_due: "Mark paid",
  deposit_due: "Mark paid",
  auto_charge: "Got it",
  other: "Mark done",
};

function dueText(date: string, days: number) {
  const time = timePart(date);
  if (days < 0) return `${days === -1 ? "1 day" : `${-days} days`} overdue`;
  return `${days === 0 ? "Today" : days === 1 ? "Tomorrow" : fmtDate(date)}${time ? ` ${time}` : ""}`;
}

function DeadlineRow({ alert, done, onOpen }: { alert: Extract<Alert, { kind: "deadline" }>; done?: boolean; onOpen: () => void }) {
  const { data: boot } = useBootstrap();
  const { setStatus } = useDeadlineActions();
  const { deadline: d, item } = alert;
  const days = nightsBetween(todayLocal(), d.dueLocal.slice(0, 10));
  const owner = item.bookedBy === boot?.me.id ? "yours" : boot?.users.find((u) => u.id === item.bookedBy)?.name;
  const pays = d.kind === "payment_due" || d.kind === "deposit_due";
  const total = Number(item.costAmount);
  const amount =
    d.kind === "other" || d.kind === "free_cancellation" ? null : (d.label ?? (d.kind !== "deposit_due" && total && item.costCurrency ? `${fmtMoney(total, item.costCurrency)} booking` : null));
  const meta = [
    done && days < 0 ? fmtDate(d.dueLocal) : dueText(d.dueLocal, days),
    item.bookingPlatform && `${item.bookingPlatform}${owner ? `, ${owner}` : ""}`,
    amount,
    // Their own words don't say which booking it is
    d.kind === "other" && d.label && item.title,
  ].filter(Boolean);
  const href = webHref(item.bookingUrl);
  return (
    <Row
      emoji={DEADLINE_META[d.kind].emoji}
      title={deadlineAction(d, item.title)}
      meta={meta.join(" · ")}
      urgent={!done && alert.bucket === "now"}
      done={done}
      onOpen={onOpen}
      link={done ? null : { label: href ? (pays ? "Pay" : "Open booking") : "Details", href }}
      action={d.status === "done" ? { label: "Undo", onClick: () => setStatus.mutate({ id: d.id, status: "open" }) } : done ? null : { label: SETTLE[d.kind], onClick: () => setStatus.mutate({ id: d.id, status: "done" }) }}
    />
  );
}

function EntryRow({ alert, done }: { alert: Extract<Alert, { kind: "entry" }>; done?: boolean }) {
  const { data: boot } = useBootstrap();
  const toggle = useToggleStep();
  const [open, setOpen] = useState(false);
  const { checklist: c, step: s, flight, doneBy } = alert;
  const today = todayLocal();
  const me = boot?.me.id ?? "";
  const mine = doneBy.includes(me);
  const users = boot?.users ?? [];
  const left = users.filter((u) => !doneBy.includes(u.id)).sort((a, b) => Number(b.id === me) - Number(a.id === me));
  const names = left.map((u, i) => (u.id === me ? (i === 0 ? "You" : "you") : u.name));
  const who = users.length > 1 && left.length ? (left.length === users.length ? (users.length === 2 ? "both of you" : "all of you") : `Only ${names.join(" and ").replace(/^You/, "you")} left`) : null;
  const notYet = !!s.opensOn && s.opensOn > today;
  const departs = flight?.startLocal ?? c.arrivalLocal;
  const days = nightsBetween(today, departs.slice(0, 10));
  const fly = days < 0 ? `You land ${fmtDate(c.arrivalLocal)}` : `You fly ${relDays(days)}`;
  const country = /^[A-Z]{2}$/.test(c.country) ? countryName(c.country) : c.country;
  const note = c.summary && !/^up to date\.?$/i.test(c.summary.trim()) ? c.summary : null;
  const href = webHref(s.url);
  const tick = () => toggle.mutate({ id: c.id, stepId: s.id });
  return (
    <Row
      emoji={s.kind === "visa" ? "🛂" : "📝"}
      title={stepAction(country, s)}
      meta={done ? "Everyone has it" : [notYet ? `Opens ${fmtDate(s.opensOn!)}` : fly, who].filter(Boolean).join(" · ")}
      urgent={!done && alert.bucket === "now"}
      done={done}
      onOpen={() => setOpen((v) => !v)}
      expanded={open}
      link={done || notYet ? null : { label: s.id === "check" ? "Check" : s.kind === "visa" ? "Apply" : "Fill in", href }}
      action={mine ? { label: "Undo mine", onClick: tick } : done || notYet ? null : { label: "I have it", onClick: tick }}
    >
      {open && (
        <div className="mt-2 flex flex-col gap-1.5 border-t border-line pt-2 text-sm text-ink-soft">
          <span>
            {s.label}. Landing {fmtDate(c.arrivalLocal)}.
          </span>
          {s.note && <span>{s.note}</span>}
          {note && <span>{note}</span>}
          {doneBy.length > 0 && <span>Done: {users.filter((u) => doneBy.includes(u.id)).map((u) => (u.id === me ? "you" : u.name)).join(" and ")}</span>}
          {href && (done || notYet) && (
            <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 self-start font-bold text-ink hover:text-coral">
              Official site <ExternalLink size={13} />
            </a>
          )}
        </div>
      )}
    </Row>
  );
}

function Fold({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="flex flex-col gap-2">
      <h3>
        <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex items-center gap-1 font-display text-base font-semibold text-ink-soft">
          {title}
          {count ? ` (${count})` : ""}
          <ChevronDown size={17} className={cx("transition", open && "rotate-180")} />
        </button>
      </h3>
      {open && children}
    </section>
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
  const [openItem, setOpenItem] = useState<string | null>(null);
  const today = todayLocal();
  const byId = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);
  const { open, done } = useMemo(
    () => buildAlerts(deadlines ?? [], checklists ?? [], byId, (boot?.users ?? []).map((u) => u.id), today),
    [deadlines, checklists, byId, boot?.users, today],
  );
  const hasUnread = notifications?.some((n) => !n.readAt);

  // Opening the Alerts tab counts as reading the feed.
  useEffect(() => {
    if (hasUnread) markRead.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUnread]);

  const rows = (list: Alert[], isDone = false) => (
    <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2 lg:items-start">
      {list.map((a) =>
        a.kind === "deadline" ? <DeadlineRow key={a.id} alert={a} done={isDone} onOpen={() => setOpenItem(a.item.id)} /> : <EntryRow key={a.id} alert={a} done={isDone} />,
      )}
    </ul>
  );
  const now = open.filter((a) => a.bucket === "now");
  const week = open.filter((a) => a.bucket === "week");
  const later = open.filter((a) => a.bucket === "later");
  const next = later[0];
  const loaded = boot && deadlines && checklists && items;

  return (
    <div className="flex flex-col gap-5">
      <DevicePushBanner />

      {loaded && !now.length && !week.length && (
        <p className="rounded-2xl bg-paper/70 px-4 py-3 text-sm text-ink-soft">
          <b className="text-ink">Nothing to do this week.</b>{" "}
          {next
            ? `Next: ${next.kind === "deadline" ? deadlineAction(next.deadline, next.item.title) : stepAction(next.checklist.country, next.step)}, ${fmtDate(next.date)}.`
            : "Payments, cancellation dates and entry forms show up here when they're due."}
        </p>
      )}
      {now.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="font-display text-lg font-semibold">Now</h3>
          {rows(now)}
        </section>
      )}
      {week.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="font-display text-lg font-semibold">This week</h3>
          {rows(week)}
        </section>
      )}
      {later.length > 0 && (
        <Fold title="Later" count={later.length}>
          {rows(later)}
        </Fold>
      )}
      {done.length > 0 && (
        <Fold title="Done" count={done.length}>
          {rows(done, true)}
        </Fold>
      )}

      <Fold title="Recent reminders" count={Math.min(notifications?.length ?? 0, 20)}>
        {!notifications?.length ? (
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
                    <span className="block font-semibold">{n.title}</span>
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
      </Fold>

      <ItemSheet item={openItem ? (byId.get(openItem) ?? null) : null} onClose={() => setOpenItem(null)} />
    </div>
  );
}
