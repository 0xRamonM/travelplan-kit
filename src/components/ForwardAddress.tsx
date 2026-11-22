import { useState } from "react";
import { Check, Copy, Mail } from "lucide-react";
import { useBootstrap } from "../lib/api.js";
import { cx } from "./ui.js";

/** The booking-forwarding address, one tap to copy. Hidden until it's configured. */
export function ForwardAddress({ className, compact }: { className?: string; compact?: boolean }) {
  const { data: boot } = useBootstrap();
  const [copied, setCopied] = useState(false);
  const address = boot?.inboundAddress;
  if (!address) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      // Older iOS without clipboard permission: fall back to a hidden input.
      const el = document.createElement("input");
      el.value = address;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      el.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      onClick={copy}
      title="Copy the address to forward booking emails to"
      className={cx(
        "flex min-w-0 items-center gap-2 rounded-2xl border border-dashed border-ink/20 bg-white text-left transition hover:border-coral active:scale-[0.98]",
        compact ? "px-3 py-1.5" : "w-full px-4 py-3",
        className,
      )}
    >
      <Mail size={compact ? 16 : 18} className="shrink-0 text-coral" />
      <span className="min-w-0 flex-1">
        {!compact && <span className="block text-xs font-bold uppercase tracking-wide text-ink-soft">Forward bookings to</span>}
        <span className={cx("block truncate font-semibold", compact ? "text-sm" : "text-[15px]")}>{address}</span>
      </span>
      <span className={cx("flex shrink-0 items-center gap-1 text-xs font-bold", copied ? "text-[#276b4d]" : "text-ink-soft")}>
        {copied ? <Check size={16} /> : <Copy size={16} />}
        {copied ? "Copied" : !compact && "Copy"}
      </span>
    </button>
  );
}
