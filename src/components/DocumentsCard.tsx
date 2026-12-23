import { ChevronRight, FolderLock } from "lucide-react";
import { unlockWithPasskey, useVault } from "../lib/vault.js";
import { cx } from "./ui.js";

/** The way into Documents on a phone, right under the calendar. */
export function DocumentsCard({ className }: { className?: string }) {
  const { vault, docs, unlocked, passkey } = useVault();
  const n = docs.length;
  const saved = docs.filter((d) => d.saved).length;
  const open = () => {
    // Ask for Face ID on this same tap; if it's cancelled, the page offers the passphrase.
    if (passkey && !unlocked) void unlockWithPasskey().catch(() => {});
    window.location.hash = "documents";
  };
  return (
    <button onClick={open} className={cx("flex items-center gap-3 rounded-3xl border border-line bg-paper p-4 text-left shadow-soft", className)}>
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-coral-soft text-coral">
        <FolderLock size={22} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-lg font-semibold leading-tight">Documents</span>
        <span className="block text-sm text-ink-soft">
          {!vault || !n ? "Passports, insurance and other papers" : saved === n ? `${n} saved, ready offline` : `${n} saved, ${saved} ready offline`}
        </span>
      </span>
      <ChevronRight size={20} className="shrink-0 text-ink-faint" />
    </button>
  );
}
