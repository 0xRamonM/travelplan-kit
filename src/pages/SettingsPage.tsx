import { useEffect, useState } from "react";
import { Bell, BellOff, ChevronDown, ScanFace, Smartphone } from "lucide-react";
import { NOTIFY_CATEGORIES } from "../../shared/items.js";
import { useQueryClient } from "@tanstack/react-query";
import { api, useBootstrap, usePasskeys, useSaveMe } from "../lib/api.js";
import { wasCancelled } from "../lib/passkey.js";
import { providerName } from "../lib/providers.js";
import { canAddPasskey, confirmFaceId, confirmPassword, lock, skipFaceId, useSession } from "../lib/session.js";
import { disablePush, enablePush, pushState, type PushState } from "../lib/push.js";
import { TripSettings } from "../components/TripSettings.js";
import { PipMemorySection } from "../components/PipMemory.js";
import { useThemePref, type ThemePref } from "../lib/theme.js";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";

import { Button, cx } from "../components/ui.js";

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  const online = useOnline();
  return (
    <button
      disabled={!online}
      title={online ? undefined : OFFLINE_HINT}
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cx("relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50", on ? "bg-coral" : "bg-line")}
    >
      <span className={cx("absolute top-0.5 h-6 w-6 rounded-full bg-card shadow transition-all", on ? "left-[22px]" : "left-0.5")} />
    </button>
  );
}

function DevicePush() {
  const { data: boot } = useBootstrap();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    pushState().then(setState);
  }, []);

  const run = async (fn: () => Promise<PushState | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const s = await fn();
      if (s) setState(s);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const test = () =>
    run(async () => {
      await api("/push/test", { method: "POST" });
      setMsg("Sent. It should arrive in a few seconds.");
    });

  return (
    <div className="flex flex-col gap-3 rounded-3xl border border-line bg-card/70 p-4">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-coral-soft text-coral">
          {state === "on" ? <Bell size={20} /> : state === "needs-home-screen" ? <Smartphone size={20} /> : <BellOff size={20} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-display font-semibold">This device</div>
          <p className="text-sm text-ink-soft">
            {state === null && "Checking…"}
            {state === "on" && "Notifications are on. Reminders arrive around 9:00 your local time, the diary one in the evening."}
            {state === "off" && "Notifications are off on this device."}
            {state === "denied" &&
              "Notifications are blocked for this app. Turn them on in your phone's Settings → Notifications → Travel Plan, then come back."}
            {state === "unsupported" && "This browser can't receive notifications. Use the home-screen app on your iPhone, or Chrome/Safari on a computer."}
            {state === "needs-home-screen" &&
              "On iPhone, notifications only work from the home-screen app: tap Share → Add to Home Screen, open Travel Plan from there, and turn them on."}
          </p>
        </div>
      </div>
      {boot?.pushKey ? (
        <div className="flex flex-wrap gap-2">
          {state === "off" && (
            <Button needsNet size="sm" disabled={busy} onClick={() => run(() => enablePush(boot.pushKey!))}>
              <Bell size={16} /> Turn on notifications
            </Button>
          )}
          {state === "on" && (
            <>
              <Button needsNet size="sm" variant="soft" disabled={busy} onClick={test}>
                Send a test
              </Button>
              <Button needsNet size="sm" variant="ghost" disabled={busy} onClick={() => run(disablePush)}>
                Turn off on this device
              </Button>
            </>
          )}
        </div>
      ) : (
        <p className="text-xs text-ink-faint">Push isn't set up on the server yet.</p>
      )}
      {msg && <p className="text-sm font-semibold text-ink-soft">{msg}</p>}
    </div>
  );
}

const THEMES: { id: ThemePref; label: string }[] = [
  { id: "system", label: "Auto" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

function Appearance() {
  const [pref, setPref] = useThemePref();
  return (
    <section className="flex items-center gap-3 rounded-3xl border border-line bg-paper px-5 py-4 shadow-soft">
      <div className="min-w-0 flex-1">
        <div className="font-display font-semibold">Appearance</div>
        <div className="text-sm text-ink-soft">{pref === "system" ? "Follows your phone's setting" : "Just on this device"}</div>
      </div>
      <div role="radiogroup" aria-label="Theme" className="flex shrink-0 rounded-full border border-line bg-card p-1">
        {THEMES.map((t) => (
          <button
            key={t.id}
            role="radio"
            aria-checked={pref === t.id}
            onClick={() => setPref(t.id)}
            className={cx("rounded-full px-3 py-1.5 text-sm font-bold transition", pref === t.id ? "bg-ink text-on-ink" : "text-ink-soft hover:text-ink")}
          >
            {t.label}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The app lock on this device, and every passkey that opens this account. */
function FaceIdSection() {
  const { protected: on } = useSession();
  const { data: passkeys } = usePasskeys();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async (id: string, current: boolean) => {
    if (!confirm(current ? "Remove this device's Face ID? You'll be signed out here." : "Remove this Face ID? Devices that use it are signed out.")) return;
    setBusy(true);
    setError(null);
    try {
      if (!canAddPasskey()) {
        if (on) await confirmFaceId();
        else {
          const password = prompt("Your login password");
          if (!password) return;
          await confirmPassword(password);
        }
      }
      await api(`/passkeys/${id}`, { method: "DELETE" });
      await qc.invalidateQueries({ queryKey: ["passkeys"] });
    } catch (err) {
      if (!wasCancelled(err)) setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-3xl border border-line bg-paper p-5 shadow-soft">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-coral-soft text-coral">
          <ScanFace size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-display font-semibold">App lock</div>
          <p className="text-sm text-ink-soft">
            {on ? "Face ID or fingerprint, when the app opens and after 2 minutes away" : "Off on this device, so nothing is kept here for offline use"}
          </p>
        </div>
        {on ? (
          <Button size="sm" variant="soft" onClick={() => lock()}>
            Lock now
          </Button>
        ) : (
          <Button size="sm" needsNet onClick={() => skipFaceId(false)}>
            Turn on
          </Button>
        )}
      </div>
      {passkeys?.map((p) => (
        <div key={p.id} className="flex items-center gap-3 rounded-2xl bg-card/70 px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">{providerName(p.provider)}</div>
            <div className="text-sm text-ink-soft">
              {p.current ? "Used on this device" : p.lastUsedAt ? `Last used ${new Date(p.lastUsedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : "Not used yet"}
              {p.documents && ", opens Documents"}
            </div>
          </div>
          <Button size="sm" variant="ghost" needsNet disabled={busy} onClick={() => void remove(p.id, p.current)}>
            Remove
          </Button>
        </div>
      ))}
      {error && <p role="alert" className="text-sm font-semibold text-danger">{error}</p>}
    </section>
  );
}

/** For a lost phone or a browser you forgot to sign out of. */
function SignOutOthers() {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [ended, setEnded] = useState(0);
  const run = async () => {
    if (!confirm("Sign out everywhere else? This device stays signed in.")) return;
    setState("busy");
    try {
      const r = await api<{ ended: number }>("/auth/logout-others", { method: "POST" });
      setEnded(r.ended);
      setState("done");
    } catch {
      setState("error");
    }
  };
  if (state === "done") return <p className="text-sm text-ink-soft">{ended ? `Signed out of ${ended} other device${ended === 1 ? "" : "s"}.` : "No other devices were signed in."}</p>;
  return (
    <button onClick={run} disabled={state === "busy"} className="text-sm font-semibold text-ink-soft underline decoration-line hover:text-ink">
      {state === "error" ? "Couldn't do that. Try again" : "Sign out of my other devices"}
    </button>
  );
}

export function SettingsPage({ onLogout }: { onLogout: () => void }) {
  const { data: boot } = useBootstrap();
  const saveMe = useSaveMe();
  const [tripOpen, setTripOpen] = useState(false);
  const [prefs, setPrefs] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (boot) setPrefs(boot.me.notifyPrefs ?? {});
  }, [boot]);
  if (!boot) return null;

  const setPref = (id: string, on: boolean) => {
    setPrefs((p) => ({ ...p, [id]: on }));
    saveMe.mutate({ notifyPrefs: { [id]: on } });
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div>
        <h2 className="squiggle inline-block font-display text-2xl font-semibold">Notifications</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Reminders arrive around 9:00 wherever your phone is. The diary one comes in the evening, only if nobody has added to that day. You each get them on every device you turn them on.
        </p>
      </div>

      <DevicePush />

      <section className="flex flex-col gap-1 rounded-3xl border border-line bg-paper p-2 shadow-soft">
        <div className="px-3 pt-2 pb-1 text-xs font-bold uppercase tracking-wide text-ink-soft">Remind me about</div>
        {NOTIFY_CATEGORIES.map((c) => (
          <div key={c.id} className="flex items-center gap-3 rounded-2xl px-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{c.label}</div>
              <div className="text-sm text-ink-soft">{c.hint}</div>
            </div>
            <Toggle on={prefs[c.id] !== false} onChange={(v) => setPref(c.id, v)} label={c.label} />
          </div>
        ))}
      </section>

      <section className="rounded-3xl border border-line bg-paper shadow-soft">
        <button onClick={() => setTripOpen((o) => !o)} className="flex w-full items-center justify-between px-5 py-4 text-left">
          <span>
            <span className="block font-display font-semibold">Trip details</span>
            <span className="text-sm text-ink-soft">Name, dates, places, passport and currency</span>
          </span>
          <ChevronDown size={20} className={cx("text-ink-soft transition", tripOpen && "rotate-180")} />
        </button>
        {tripOpen && (
          <div className="px-5 pb-5">
            <TripSettings trip={boot.trip} onDone={() => setTripOpen(false)} onLogout={onLogout} />
          </div>
        )}
      </section>

      <Appearance />

      <FaceIdSection />

      <PipMemorySection />

      {!tripOpen && (
        <div className="flex flex-col items-center gap-1">
          <Button variant="ghost" onClick={onLogout}>
            Sign out
          </Button>
          <SignOutOthers />
        </div>
      )}
    </div>
  );
}
