import { useEffect, useState } from "react";
import { ScanFace } from "lucide-react";
import { passkeysSupported, wasCancelled } from "../lib/passkey.js";
import { signInWithPasskey, signInWithPassword, useSession } from "../lib/session.js";
import { Button, Field, Input } from "../components/ui.js";

/** Signing in. `onBack`: opened from the lock screen, for when Face ID won't work. */
export function LoginPage({ onBack }: { onBack?: () => void }) {
  const { notice } = useSession();
  const [faceId, setFaceId] = useState(false);
  useEffect(() => {
    if (!onBack) void passkeysSupported().then(setFaceId);
  }, [onBack]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="relative w-full max-w-sm">
        <div className="absolute -top-10 left-1/2 -translate-x-1/2 text-6xl bob">✈️</div>
        <form
          className="flex flex-col gap-4 rounded-[32px] border border-line bg-paper p-7 pt-10 shadow-pop"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await signInWithPassword(email, password);
            } catch (err) {
              setError(err instanceof Error ? err.message : "Could not sign in");
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="text-center">
            <h1 className="font-display text-3xl font-semibold">Hello, traveller</h1>
            <p className="mt-1 text-sm text-ink-soft">{(!onBack && notice) || "Sign in to see the plan."}</p>
          </div>
          <Field label="Email">
            <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <Field label="Password">
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </Field>
          {error && <div className="rounded-2xl bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger">{error}</div>}
          <Button type="submit" disabled={busy} className="mt-1">
            {busy ? "Signing in…" : "Let's go"}
          </Button>
          {faceId && (
            <Button
              type="button"
              variant="soft"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await signInWithPasskey();
                } catch (err) {
                  if (!wasCancelled(err)) setError(err instanceof Error ? err.message : "Could not sign in");
                } finally {
                  setBusy(false);
                }
              }}
            >
              <ScanFace size={19} /> Sign in with Face ID or fingerprint
            </Button>
          )}
          {onBack && (
            <Button type="button" variant="ghost" onClick={onBack}>
              Back
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}
