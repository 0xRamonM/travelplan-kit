import { useState } from "react";
import { api } from "../lib/api.js";
import { Button, Field, Input } from "../components/ui.js";

export function LoginPage({ onLoggedIn }: { onLoggedIn: () => void }) {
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
              await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
              onLoggedIn();
            } catch (err) {
              setError(err instanceof Error ? err.message : "Could not sign in");
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="text-center">
            <h1 className="font-display text-3xl font-semibold">Hello, traveller</h1>
            <p className="mt-1 text-sm text-ink-soft">Sign in to see the plan.</p>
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
          {error && <div className="rounded-2xl bg-[#fff1ea] px-4 py-2.5 text-sm font-semibold text-[#c2410c]">{error}</div>}
          <Button type="submit" disabled={busy} className="mt-1">
            {busy ? "Signing in…" : "Let's go"}
          </Button>
        </form>
      </div>
    </div>
  );
}
