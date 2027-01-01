import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, Check, Copy, FileText, KeyRound, Loader2, Mail, Pencil, RotateCcw, X } from "lucide-react";
import type { InboxEmail, Item, ItemInput } from "../../shared/items.js";
import { useApproveProposal, useBootstrap, useInbox, useInboxAction, useItems, useRemoveProposal, useUndoResolved } from "../lib/api.js";
import { emailBody } from "../lib/offline.js";
import { AlertsTab } from "./AlertsTab.js";
import { userName } from "../lib/format.js";
import { ItemFacts, ItemSheet } from "../components/ItemDetails.js";
import { ItemForm } from "../components/ItemForm.js";
import { Button, Empty, Sheet, TypeBadge, cx } from "../components/ui.js";

/** ItemFacts renders saved items; give a proposal the fields it expects. */
function asPreview(input: ItemInput): Item {
  return {
    id: "",
    type: input.type ?? "note",
    status: input.status ?? "booked",
    title: input.title ?? "",
    startLocal: input.startLocal ?? null,
    startTz: input.startTz ?? null,
    endLocal: input.endLocal ?? null,
    endTz: input.endTz ?? null,
    allDay: input.allDay ?? false,
    ideaWeek: input.ideaWeek ?? null,
    ideaPlace: input.ideaPlace ?? null,
    locationName: input.locationName ?? null,
    address: input.address ?? null,
    confirmationCode: input.confirmationCode ?? null,
    bookingUrl: input.bookingUrl ?? null,
    notes: input.notes ?? null,
    details: input.details ?? {},
    costAmount: input.costAmount ?? null,
    costCurrency: input.costCurrency ?? null,
    paidBy: input.paidBy ?? null,
    bookedBy: input.bookedBy ?? null,
    bookingPlatform: input.bookingPlatform ?? null,
    bookingAccount: input.bookingAccount ?? null,
    createdBy: null,
    updatedBy: null,
    createdAt: "",
    updatedAt: "",
  };
}

const fmtReceived = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** A notice with any Google confirmation link turned into a button. */
function NoticeText({ text }: { text: string }) {
  const link = text.match(/https:\/\/mail(?:-settings)?\.google\.com\/\S+/)?.[0];
  const rest = link ? text.replace(`Confirm it here: ${link}`, "").replace(link, "") : text;
  return (
    <span className="flex flex-col items-start gap-2">
      <span>{rest.trim()}</span>
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer" className="rounded-full bg-ink px-3 py-1.5 text-on-ink">
          Confirm forwarding
        </a>
      )}
    </span>
  );
}

function OriginalEmail({ id }: { id: string }) {
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = async () => {
    setOpen(!open);
    if (text === null) {
      const r = await emailBody(id).catch(() => ({ text: "Could not load the email." }));
      setText(r.text);
    }
  };
  return (
    <div>
      <button onClick={toggle} className="text-sm font-bold text-ink-soft hover:text-ink">
        {open ? "Hide original email" : "Show original email"}
      </button>
      {open && (
        <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-2xl border border-line bg-card px-3 py-2 font-sans text-sm text-ink-soft">
          {text ?? "Loading…"}
        </pre>
      )}
    </div>
  );
}

function EmailCard({ email, onEdit, onOpenItem }: { email: InboxEmail; onEdit: (index: number) => void; onOpenItem: (id: string) => void }) {
  const { data: boot } = useBootstrap();
  const approve = useApproveProposal();
  const action = useInboxAction();
  const remove = useRemoveProposal();
  const undo = useUndoResolved();
  const [error, setError] = useState<string | null>(null);
  const who = userName(boot?.users, email.userId) ?? email.fromAddress;

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    }
  };

  return (
    <article className="flex min-w-0 flex-col gap-4 rounded-3xl border border-line bg-paper p-4 shadow-soft sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-display text-lg font-semibold leading-tight">{email.subject || "(no subject)"}</h3>
          <div className="mt-0.5 text-xs font-semibold text-ink-soft">
            Forwarded by {who} · {fmtReceived(email.receivedAt)}
            {email.attachments.some((a) => a.contentType === "application/pdf") && (
              <span className="ml-1.5 inline-flex items-center gap-0.5">
                <FileText size={12} /> PDF
              </span>
            )}
          </div>
        </div>
        <Button needsNet
          variant="ghost"
          size="sm"
          aria-label="Archive"
          title="Archive"
          disabled={action.isPending}
          onClick={() => run(() => action.mutateAsync({ id: email.id, action: "archive" }))}
        >
          <Archive size={16} />
        </Button>
      </header>

      {email.status === "processing" && (
        <div className="flex items-center gap-2 rounded-2xl bg-cream px-3 py-2.5 text-sm font-semibold text-ink-soft">
          <Loader2 size={16} className="animate-spin" /> Reading the email…
        </div>
      )}

      {(email.status === "failed" || email.status === "ignored") && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-cream px-3 py-2.5 text-sm">
          <span className="font-semibold text-ink-soft">
            {email.status === "failed" ? `Couldn't read this one: ${email.error ?? "unknown error"}` : `Nothing to add or tick off. ${email.error ?? ""}`}
          </span>
          <Button needsNet size="sm" variant="soft" onClick={() => run(() => action.mutateAsync({ id: email.id, action: "retry" }))}>
            <RotateCcw size={14} /> Try again
          </Button>
        </div>
      )}

      {email.status === "notice" && (
        <div className="flex items-start gap-2 rounded-2xl bg-warn-soft px-3 py-2.5 text-sm font-semibold text-ink">
          <KeyRound size={16} className="mt-0.5 shrink-0 text-warn" />
          <NoticeText text={email.error ?? ""} />
        </div>
      )}

      {email.summary && email.status !== "ignored" && <p className="text-sm text-ink-soft">{email.summary}</p>}

      {email.resolved?.map((r, i) => (
        <div key={`r${i}`} className={cx("flex flex-wrap items-center justify-between gap-2 rounded-3xl border border-line bg-card/70 p-4", r.undone && "opacity-60")}>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cx("font-display font-semibold", r.undone && "line-through")}>{r.label}</span>
              <span className={cx("rounded-full px-2 py-0.5 text-xs font-bold", r.undone ? "bg-cream text-ink-soft" : "bg-ok-soft text-ok")}>
                {r.undone ? "Reopened" : `Ticked off${r.userIds.length ? ` for ${r.userIds.map((u) => userName(boot?.users, u) ?? "?").join(" and ")}` : ""}`}
              </span>
            </div>
            {r.evidence && <div className="mt-1 text-sm text-ink-soft">“{r.evidence}”</div>}
          </div>
          {!r.undone && (
            <Button needsNet variant="ghost" size="sm" disabled={undo.isPending} onClick={() => run(() => undo.mutateAsync({ id: email.id, index: i }))}>
              <RotateCcw size={14} /> Undo
            </Button>
          )}
        </div>
      ))}

      {email.proposals.map((p, i) => {
        const removed = p.state === "dismissed";
        const pending = p.state === "pending";
        return (
          <div
            key={i}
            className={cx("flex flex-col gap-3 rounded-3xl border bg-card/70 p-4", pending ? "border-coral/40" : "border-line", removed && "opacity-60")}
          >
            <div className="flex flex-wrap items-center gap-2">
              <TypeBadge type={p.item.type ?? "note"} />
              <span className={cx("font-display font-semibold", removed && "line-through")}>{p.item.title}</span>
              {p.state === "approved" && (
                <span className="rounded-full bg-ok-soft px-2 py-0.5 text-xs font-bold text-ok">
                  {p.action === "updated" ? "Updated on the calendar" : p.action === "cancelled" ? "Marked cancelled" : "Added to the calendar"}
                </span>
              )}
              {removed && (
                <span className="rounded-full bg-cream px-2 py-0.5 text-xs font-bold text-ink-soft">
                  {p.action === "cancelled" ? "Cancellation (nothing to cancel)" : "Removed"}
                </span>
              )}
            </div>
            {pending && <ItemFacts item={asPreview(p.item)} compact />}
            <div className="flex flex-wrap justify-end gap-2">
              {p.state === "approved" && p.itemId && (
                <>
                  <Button needsNet
                    variant="ghost"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => {
                      if (!confirm(p.action === "added" ? `Remove “${p.item.title}” from the calendar?` : "Hide this from the Inbox? The calendar item stays.")) return;
                      run(() => remove.mutateAsync({ id: email.id, index: i }));
                    }}
                  >
                    <X size={16} /> Remove
                  </Button>
                  <Button variant="soft" size="sm" onClick={() => onOpenItem(p.itemId!)}>
                    <Pencil size={14} /> Open
                  </Button>
                </>
              )}
              {pending && (
                <>
                  <Button needsNet
                    variant="ghost"
                    size="sm"
                    disabled={action.isPending}
                    onClick={() => run(() => action.mutateAsync({ id: email.id, action: "dismiss", index: i }))}
                  >
                    <X size={16} /> Dismiss
                  </Button>
                  <Button variant="soft" size="sm" onClick={() => onEdit(i)}>
                    <Pencil size={14} /> Edit
                  </Button>
                  <Button needsNet size="sm" disabled={approve.isPending} onClick={() => run(() => approve.mutateAsync({ id: email.id, index: i, data: p.item }))}>
                    <Check size={16} /> Add to trip
                  </Button>
                </>
              )}
            </div>
          </div>
        );
      })}

      {error && <div className="rounded-2xl bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger">{error}</div>}
      <OriginalEmail id={email.id} />
    </article>
  );
}

const BOOKING_SENDERS = "booking.com OR airbnb.com OR agoda.com OR expedia.com OR hotels.com OR trip.com OR hostelworld.com OR getyourguide.com";

function AutoForwardHelp({ address }: { address?: string | null }) {
  const to = address ?? "the trip address";
  return (
    <details className="rounded-2xl bg-cream px-4 py-3 text-sm text-ink-soft [&_summary]:cursor-pointer">
      <summary className="font-semibold text-ink">Forward automatically from Gmail</summary>
      <ol className="mt-2 flex list-decimal flex-col gap-1.5 pl-5">
        <li>
          In Gmail, open Settings → <b>Forwarding and POP/IMAP</b> → <b>Add a forwarding address</b> and enter {to}.
        </li>
        <li>Gmail's confirmation shows up here in the Inbox within a minute. Tap Confirm forwarding on it.</li>
        <li>
          Create a filter with <b>From</b> set to the sites you book with, for example{" "}
          <code className="break-all rounded bg-paper px-1 py-0.5 text-xs">{BOOKING_SENDERS}</code>
          , plus your airlines.
        </li>
        <li>
          Choose <b>Forward it to</b> {to}. You keep your own copy, and anything that isn't a booking is ignored.
        </li>
      </ol>
      <p className="mt-2">Works for each person's Gmail or Google Workspace address that's set up in this app.</p>
    </details>
  );
}

function ForwardAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard?.writeText(address).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-3 py-1 font-mono text-sm font-semibold hover:bg-cream"
    >
      {address} {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

type InboxTab = "alerts" | "emails";

export function InboxPage() {
  const { data: boot } = useBootstrap();
  const { data: emails, isPending } = useInbox();
  const { data: items } = useItems();
  const approve = useApproveProposal();
  const [tab, setTab] = useState<InboxTab>(() => (sessionStorageGet("tp:inboxTab") === "emails" ? "emails" : "alerts"));
  const [editing, setEditing] = useState<{ email: InboxEmail; index: number } | null>(null);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const address = boot?.inboundAddress;

  // An email that settled an alert changes the Alerts tab too.
  const qc = useQueryClient();
  const settled = (emails ?? []).reduce((n, e) => n + (e.resolved?.length ?? 0), 0);
  useEffect(() => {
    if (!settled) return;
    qc.invalidateQueries({ queryKey: ["checklists"] });
    qc.invalidateQueries({ queryKey: ["deadlines"] });
  }, [settled, qc]);

  const pick = (t: InboxTab) => {
    setTab(t);
    sessionStorageSet("tp:inboxTab", t);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="squiggle inline-block font-display text-2xl font-semibold">Inbox</h2>
        <div className="flex rounded-full border border-line bg-card p-0.5 shadow-soft">
          {(["alerts", "emails"] as const).map((t) => (
            <button
              key={t}
              onClick={() => pick(t)}
              className={cx("rounded-full px-4 py-1.5 text-sm font-bold transition", tab === t ? "bg-ink text-on-ink" : "text-ink-soft hover:text-ink")}
            >
              {t === "alerts" ? "Alerts" : "Emails"}
            </button>
          ))}
        </div>
      </div>

      {tab === "alerts" ? (
        <AlertsTab />
      ) : (
        <>
          <p className="text-sm text-ink-soft">
            Forward booking confirmations, visa approvals and payment receipts{address ? " to " : " to the trip address"}
            {address && <ForwardAddress address={address} />} and they go straight onto the calendar or tick off the matching alert. Undo anything that's wrong.
          </p>
          <AutoForwardHelp address={address} />
          {isPending ? null : !emails?.length ? (
            <Empty emoji="📬" title="No emails yet">
              Forward a flight, hotel or tour confirmation from your own email address and it shows up here in a minute.
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {emails.map((e) => (
                <EmailCard key={e.id} email={e} onEdit={(index) => setEditing({ email: e, index })} onOpenItem={setOpenItem} />
              ))}
            </div>
          )}
        </>
      )}

      <ItemSheet item={openItem ? (items?.find((i) => i.id === openItem) ?? null) : null} onClose={() => setOpenItem(null)} />
      <Sheet
        open={!!editing}
        onClose={() => setEditing(null)}
        title={
          <span className="flex items-center gap-2">
            <Mail size={18} /> Check and add
          </span>
        }
        wide
      >
        {editing && (
          <ItemForm
            initial={editing.email.proposals[editing.index].item}
            submitLabel="Add to trip"
            onSubmit={async (data) => (await approve.mutateAsync({ id: editing.email.id, index: editing.index, data })).item}
            onSaved={() => setEditing(null)}
            onCancel={() => setEditing(null)}
          />
        )}
      </Sheet>
    </div>
  );
}

function sessionStorageGet(k: string) {
  try {
    return sessionStorage.getItem(k);
  } catch {
    return null;
  }
}
function sessionStorageSet(k: string, v: string) {
  try {
    sessionStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
}
