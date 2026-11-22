import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { X } from "lucide-react";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";
import { STATUS_LABEL, TYPE_META, type ItemStatus, type ItemType } from "../../shared/items.js";

// Literal class names so Tailwind picks them up.
export const TYPE_STYLE: Record<ItemType, string> = {
  flight: "bg-flight text-flight-ink",
  hotel: "bg-hotel text-hotel-ink",
  car: "bg-car text-car-ink",
  activity: "bg-activity text-activity-ink",
  food: "bg-food text-food-ink",
  transport: "bg-transport text-transport-ink",
  note: "bg-note text-note-ink",
};

export const TYPE_BORDER: Record<ItemType, string> = {
  flight: "border-flight-ink/30",
  hotel: "border-hotel-ink/30",
  car: "border-car-ink/30",
  activity: "border-activity-ink/30",
  food: "border-food-ink/30",
  transport: "border-transport-ink/30",
  note: "border-note-ink/30",
};

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "soft" | "ghost" | "danger";
  size?: "sm" | "md";
  /** Disable with a hint while offline (the action needs the server). */
  needsNet?: boolean;
};

export function Button({ variant = "primary", size = "md", className, needsNet, ...rest }: BtnProps) {
  const online = useOnline();
  const blocked = needsNet && !online;
  return (
    <button
      {...rest}
      disabled={rest.disabled || blocked}
      title={blocked ? OFFLINE_HINT : rest.title}
      className={cx(
        blocked && "!pointer-events-auto cursor-not-allowed",
        "inline-flex items-center justify-center gap-1.5 rounded-full font-bold transition active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none",
        size === "sm" ? "px-3 py-1.5 text-sm" : "px-4 py-2.5 text-[15px]",
        variant === "primary" && "bg-coral text-white shadow-soft hover:brightness-105",
        variant === "soft" && "bg-white text-ink border border-line shadow-soft hover:bg-cream",
        variant === "ghost" && "text-ink-soft hover:bg-white/70 hover:text-ink",
        variant === "danger" && "text-[#c2410c] hover:bg-[#fff1ea]",
        className,
      )}
    />
  );
}

export function Field({ label, children, className, hint }: { label: string; children: ReactNode; className?: string; hint?: string }) {
  return (
    <label className={cx("flex flex-col gap-1 min-w-0", className)}>
      <span className="text-xs font-bold uppercase tracking-wide text-ink-soft">{label}</span>
      {children}
      {hint && <span className="text-xs text-ink-faint">{hint}</span>}
    </label>
  );
}

const inputCls =
  "w-full min-w-0 rounded-2xl border border-line bg-white px-3.5 py-2.5 text-[15px] text-ink placeholder:text-ink-faint outline-none transition focus:border-coral focus:ring-4 focus:ring-coral/15";

export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(inputCls, p.className)} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(inputCls, "pr-8", p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea {...p} className={cx(inputCls, "min-h-24 resize-y", p.className)} />
);

/** Centered card on desktop, bottom sheet on phones. */
export function Sheet({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-x-0 top-0 bottom-[var(--tabbar-h)] z-[45] flex items-end justify-center sm:bottom-0 sm:items-center sm:p-6">
      <div className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" onClick={onClose} />
      <div
        role="dialog"
        className={cx(
          "slide-up relative flex max-h-[75dvh] w-full flex-col overflow-hidden rounded-t-[28px] bg-paper shadow-pop sm:rounded-[28px]",
          wide ? "sm:max-w-2xl" : "sm:max-w-lg",
        )}
      >
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          <div className="min-w-0 flex-1 font-display text-xl font-semibold">{title}</div>
          <button onClick={onClose} className="rounded-full p-2 text-ink-soft hover:bg-cream" aria-label="Close">
            <X size={20} />
          </button>
        </div>
        <div className="overflow-y-auto px-5 pb-6">{children}</div>
      </div>
    </div>
  );
}

export function TypeBadge({ type, className }: { type: ItemType; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold", TYPE_STYLE[type], className)}>
      <span>{TYPE_META[type].emoji}</span>
      {TYPE_META[type].label}
    </span>
  );
}

export function StatusChip({ status }: { status: ItemStatus }) {
  const style: Record<ItemStatus, string> = {
    idea: "border-dashed border-ink-faint text-ink-soft",
    planned: "border-sun bg-[#fff7dc] text-[#7d6312]",
    booked: "border-[#8fd3ae] bg-[#e7f8ee] text-[#276b4d]",
    cancelled: "border-line bg-cream text-ink-faint line-through",
  };
  return (
    <span className={cx("inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold", style[status])}>
      {status === "booked" && "✓ "}
      {STATUS_LABEL[status]}
    </span>
  );
}

export function Avatar({ name, color, size = 26 }: { name: string; color: string; size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-display font-semibold text-ink ring-2 ring-white"
      style={{ background: color, width: size, height: size, fontSize: size * 0.45 }}
      title={name}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Empty({ emoji, title, children }: { emoji: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-[28px] border-2 border-dashed border-line bg-paper/70 px-6 py-12 text-center">
      <div className="bob text-4xl">{emoji}</div>
      <div className="font-display text-lg font-semibold">{title}</div>
      {children && <div className="max-w-sm text-sm text-ink-soft">{children}</div>}
    </div>
  );
}
