import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ScanFace } from "lucide-react";
import { passkeysSupported, wasCancelled } from "../lib/passkey.js";
import { accountPasskeys, canAddPasskey, confirmPassword, setUpFaceId, signOut, unlock, useSession } from "../lib/session.js";
import { Button, Field, Input } from "../components/ui.js";
import { LoginPage } from "./LoginPage.js";

const say = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong");

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="relative w-full max-w-sm">
        <div className="bob absolute -top-10 left-1/2 -translate-x-1/2 text-6xl">🧳</div>
        <div className="flex flex-col gap-4 rounded-[32px] border border-line bg-paper p-7 pt-10 shadow-pop">
          <h1 className="text-center font-display text-3xl font-semibold">{title}</h1>
          {children}
        </div>
      </div>
    </div>
  );
}

const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <div role="alert" className="rounded-2xl bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger">
      {children}
    </div>
  ) : null;

export function LockScreen() {
  const { name, notice } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState(false);
  const asked = useRef(false);

  const open = useCallback(async (byItself: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await unlock();
    } catch (err) {
      // Cancelling is a choice, and some browsers want a tap first: the button is right there.
      if (!byItself && !wasCancelled(err)) setError(say(err));
      setBusy(false);
    }
  }, []);

  // Ask as soon as the app is in front.
  useEffect(() => {
    const ask = () => {
      if (asked.current || document.visibilityState !== "visible") return;
      asked.current = true;
      void open(true);
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => document.removeEventListener("visibilitychange", ask);
  }, [open]);

  if (password) return <LoginPage onBack={() => setPassword(false)} />;
  return (
    <Frame title={name ? `Hello, ${name}` : "Locked"}>
      {notice && <p className="text-center text-sm font-semibold text-ink-soft">{notice}</p>}
      <Button onClick={() => void open(false)} disabled={busy}>
        <ScanFace size={19} /> Unlock with Face ID or fingerprint
      </Button>
      <Problem>{error}</Problem>
      <div className="flex justify-center gap-2">
        <Button variant="ghost" size="sm" needsNet onClick={() => setPassword(true)}>
          Use password
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => confirm("Sign out? The copy of the trip on this device is removed, with any diary entries not uploaded yet.") && void signOut()}
        >
          Sign out
        </Button>
      </div>
    </Frame>
  );
}

/** Right after signing in with a password on a device that has no Face ID set up. */
export function FaceIdSetup({ onSkip }: { onSkip: () => void }) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [confirmed, setConfirmed] = useState(canAddPasskey);
  // Maybe this person's passkey is already here (synced from another device).
  const [existing, setExisting] = useState(accountPasskeys().length > 0);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void passkeysSupported().then(setSupported);
  }, []);
  useEffect(() => {
    if (supported === false) onSkip();
  }, [supported, onSkip]);
  if (!supported) return <div className="grid h-full place-items-center text-4xl bob">🧭</div>;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      if (err instanceof DOMException && err.name === "InvalidStateError") {
        setExisting(true);
        setError("Face ID is already set up on this device. Use the first button.");
      } else if (!wasCancelled(err)) setError(say(err));
    } finally {
      setConfirmed(canAddPasskey());
      setBusy(false);
    }
  };

  const confirmFirst = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await confirmPassword(password);
      setPassword("");
    });
  };

  return (
    <Frame title="Lock with Face ID">
      <p className="text-[15px] text-ink-soft">
        The app opens with your face or fingerprint, and the whole trip is kept on this device, encrypted, so it works without a connection.
      </p>
      {existing && (
        <Button disabled={busy} onClick={() => run(unlock)}>
          <ScanFace size={19} /> Use my Face ID
        </Button>
      )}
      {confirmed ? (
        <Button variant={existing ? "soft" : "primary"} disabled={busy} onClick={() => run(setUpFaceId)}>
          {!existing && <ScanFace size={19} />} {existing ? "Set up a new one" : "Turn on Face ID"}
        </Button>
      ) : (
        <form onSubmit={confirmFirst} className="flex flex-col gap-3">
          <Field label="First, your password">
            <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Button type="submit" variant={existing ? "soft" : "primary"} disabled={busy || !password}>
            Continue
          </Button>
        </form>
      )}
      <Problem>{error}</Problem>
      <p className="text-center text-sm text-ink-soft">If your phone asks where to save the passkey, choose Apple Passwords.</p>
      <Button variant="ghost" size="sm" onClick={onSkip}>
        Not now
      </Button>
    </Frame>
  );
}
