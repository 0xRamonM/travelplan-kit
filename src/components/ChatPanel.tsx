import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUp, FileText, Loader2, Paperclip, RotateCcw, X } from "lucide-react";
import { api } from "../lib/api.js";
import { useOnline } from "../lib/network.js";
import { cx } from "./ui.js";

type ToolChip = { id: string; label: string; status: "running" | "done" | "error" };
type Msg = { role: "user" | "assistant"; text: string; tools: ToolChip[]; files: string[]; error?: string };
type Upload = { key: string; name: string; status: "uploading" | "ready" | "error"; error?: string; file?: { id: string; name: string; kind: "image" | "document" } };

const ACCEPT = "image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif,application/pdf,text/plain,text/csv,text/markdown,.txt,.csv,.md";

const MAX_UPLOAD_BYTES = 3.5 * 1024 * 1024;
const SENDABLE_IMAGES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

/**
 * Phone photos and screenshots are often bigger than the upload limit, or in a format
 * (HEIC) Pip can't read. Those are redrawn as a JPEG no larger than 2200px. Anything
 * else, and anything the browser can't decode, goes up unchanged.
 */
async function prepareImage(f: File): Promise<File> {
  if (!f.type.startsWith("image/") || f.type === "image/gif") return f;
  if (SENDABLE_IMAGES.includes(f.type) && f.size <= MAX_UPLOAD_BYTES) return f;
  try {
    const bitmap = await createImageBitmap(f);
    const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return f;
    // White behind transparent screenshots, which JPEG would otherwise turn black.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (!blob) return f;
    return new File([blob], f.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return f;
  }
}

/** Pasted pictures all arrive as "image.png"; give each a name you can tell apart. */
function pastedName(f: File, n: number): File {
  if (!/^image\.[a-z]+$/i.test(f.name)) return f;
  const time = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }).replace(":", ".");
  const ext = f.name.split(".").pop();
  return new File([f], `Pasted image ${time}${n ? ` (${n + 1})` : ""}.${ext}`, { type: f.type });
}

// Tiny, safe markdown: paragraphs, bullet lists, **bold**, links.
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<strong key={k++}>{m[1]}</strong>);
    else {
      const href = m[3] ?? m[4];
      out.push(
        <a key={k++} href={href} target="_blank" rel="noreferrer" className="font-semibold text-coral underline decoration-coral/40">
          {m[2] ?? href.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}
        </a>,
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Markdown({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*([-*•]|\d+\.)\s+/.test(l))) {
          return (
            <ul key={i} className="my-1.5 flex list-none flex-col gap-1">
              {lines.map((l, j) => (
                <li key={j} className="flex gap-2">
                  <span className="text-coral">•</span>
                  <span>{inline(l.replace(/^\s*([-*•]|\d+\.)\s+/, ""))}</span>
                </li>
              ))}
            </ul>
          );
        }
        const heading = /^#{1,4}\s+(.*)$/.exec(b);
        if (heading) return <p key={i} className="mt-2 font-display font-semibold">{heading[1]}</p>;
        return (
          <p key={i} className="my-1.5">
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}

export function ChatPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const online = useOnline();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const uploading = uploads.some((u) => u.status === "uploading");
  const ready = uploads.filter((u) => u.status === "ready" && u.file).map((u) => u.file!);

  async function addFiles(list: FileList | File[] | null) {
    for (const original of Array.from(list ?? [])) {
      const key = `${original.name}-${original.size}-${Math.random()}`;
      setUploads((u) => [...u, { key, name: original.name, status: "uploading" }]);
      try {
        const f = await prepareImage(original);
        const body = new FormData();
        body.append("file", f);
        const res = await fetch("/api/chat/files", { method: "POST", body });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? "Upload failed");
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "ready", file: data } : x)));
      } catch (err) {
        const error = err instanceof Error ? err.message : "Upload failed";
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "error", error } : x)));
      }
    }
  }

  useEffect(() => {
    if (!open || loaded) return;
    api<{ messages: { role: "user" | "assistant"; text: string; tools: string[]; files: string[] }[] }>("/chat")
      .then((r) => {
        setMessages(
          r.messages.map((m) => ({ ...m, tools: m.tools.map((t, i) => ({ id: String(i), label: t, status: "done" as const })) })),
        );
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [open, loaded]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open]);

  const patchLast = (fn: (m: Msg) => Msg) =>
    setMessages((ms) => (ms.length ? [...ms.slice(0, -1), fn(ms[ms.length - 1])] : ms));

  async function send(text: string) {
    const t = text.trim();
    const files = ready;
    if ((!t && files.length === 0) || busy || uploading) return;
    setInput("");
    setUploads([]);
    setBusy(true);
    setMessages((ms) => [
      ...ms,
      { role: "user", text: t, tools: [], files: files.map((f) => f.name) },
      { role: "assistant", text: "", tools: [], files: [] },
    ]);
    let mutated = false;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: t, files }),
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split("\n\n");
        buf = frames.pop() ?? "";
        for (const frame of frames) {
          const data = frame
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          const ev = JSON.parse(data);
          if (ev.type === "text") patchLast((m) => ({ ...m, text: m.text + ev.delta }));
          else if (ev.type === "tool") {
            if (ev.mutates && ev.status === "done") mutated = true;
            patchLast((m) => {
              const exists = m.tools.some((x) => x.id === ev.id);
              const chip = { id: ev.id, label: ev.label, status: ev.status };
              // Separate text written before and after a tool call.
              const text = !exists && m.text && !m.text.endsWith("\n\n") ? `${m.text}\n\n` : m.text;
              return { ...m, text, tools: exists ? m.tools.map((x) => (x.id === ev.id ? chip : x)) : [...m.tools, chip] };
            });
          } else if (ev.type === "error") patchLast((m) => ({ ...m, error: ev.message }));
        }
      }
    } catch (err) {
      patchLast((m) => ({ ...m, error: err instanceof Error ? err.message : "Something went wrong" }));
    } finally {
      setBusy(false);
      if (mutated) {
        qc.invalidateQueries({ queryKey: ["items"] });
        qc.invalidateQueries({ queryKey: ["expenses"] });
      }
    }
  }

  async function reset() {
    await api("/chat/new", { method: "POST" });
    setMessages([]);
  }

  return (
    <>
      {/* Phones: the top quarter stays visible; tapping it closes the chat */}
      {open && <div className="fixed inset-x-0 top-0 z-[45] h-[25dvh] bg-ink/10 sm:hidden" onClick={onClose} />}
      <div
      className={cx(
        // Phones: bottom three quarters, above the tab bar. Desktop: right-hand panel.
        "fixed inset-x-0 top-[25dvh] bottom-[var(--tabbar-h)] z-[45] flex justify-end sm:top-auto sm:bottom-0 sm:left-auto sm:right-0 sm:h-[max(50dvh,440px)] sm:w-[440px]",
        open ? "pointer-events-auto" : "pointer-events-none",
      )}
      aria-hidden={!open}
    >
      <div
        className={cx(
          "flex h-full w-full flex-col rounded-t-[28px] border-t border-line bg-paper shadow-pop transition-transform duration-200 sm:m-3 sm:h-[calc(100%-24px)] sm:rounded-[28px] sm:border",
          open ? "translate-x-0 translate-y-0" : "translate-y-[calc(100%+var(--tabbar-h)+8px)] sm:translate-x-[110%] sm:translate-y-0",
        )}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          addFiles(e.dataTransfer.files);
        }}
      >
        <div className="flex items-center gap-3 border-b border-line px-5 py-3">
          <div className="grid h-10 w-10 place-items-center rounded-full bg-coral-soft text-xl">🐦</div>
          <div className="flex-1 font-display text-lg font-semibold">Pip</div>
          <button onClick={reset} className="rounded-full p-2 text-ink-soft hover:bg-cream" title="New chat">
            <RotateCcw size={18} />
          </button>
          <button onClick={onClose} className="rounded-full p-2 text-ink-soft hover:bg-cream" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
          {messages.length === 0 && loaded && (
            <div className="flex flex-col items-center gap-3 pt-16 text-center">
              <div className="bob text-5xl">🐦</div>
              <div className="max-w-xs text-sm text-ink-soft">Ask about the plan, tell me what to add or change, or drop in a booking.</div>
            </div>
          )}
          <div className="flex flex-col gap-3">
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="ml-10 flex flex-col items-end gap-1.5 self-end">
                  {m.files.map((f, j) => (
                    <span key={j} className="inline-flex max-w-full items-center gap-1.5 rounded-2xl border border-line bg-card px-3 py-1.5 text-sm font-semibold">
                      <FileText size={15} className="shrink-0 text-coral" />
                      <span className="truncate">{f}</span>
                    </span>
                  ))}
                  {m.text && <div className="rounded-3xl rounded-br-lg bg-coral px-4 py-2.5 text-[15px] text-white">{m.text}</div>}
                </div>
              ) : (
                <div key={i} className="mr-6 flex flex-col gap-2 self-start">
                  {m.tools.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {m.tools.map((t) => (
                        <span
                          key={t.id}
                          className={cx(
                            "rounded-full px-2.5 py-1 text-xs font-bold",
                            t.status === "running" && "animate-pulse bg-sun/50 text-warn",
                            t.status === "done" && "bg-activity text-activity-ink",
                            t.status === "error" && "bg-danger-soft text-danger",
                          )}
                        >
                          {t.status === "done" ? "✓ " : t.status === "error" ? "✗ " : ""}
                          {t.label}
                        </span>
                      ))}
                    </div>
                  )}
                  {(m.text || (busy && i === messages.length - 1)) && (
                    <div className="rounded-3xl rounded-bl-lg bg-cream px-4 py-2.5 text-[15px] leading-relaxed">
                      {m.text ? <Markdown text={m.text} /> : <span className="animate-pulse text-ink-soft">thinking…</span>}
                    </div>
                  )}
                  {m.error && <div className="text-sm font-semibold text-danger">{m.error}</div>}
                </div>
              ),
            )}
          </div>
        </div>

        {!online && (
          <div className="border-t border-line bg-cream px-4 py-2.5 text-sm font-semibold text-ink-soft">
            Pip needs a connection. Your chat history is still here to read.
          </div>
        )}
        {uploads.length > 0 && (
          <div className="flex flex-wrap gap-1.5 border-t border-line px-3 pt-3">
            {uploads.map((u) => (
              <span
                key={u.key}
                className={cx(
                  "inline-flex max-w-[220px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold",
                  u.status === "error" ? "border-danger-line bg-danger-soft text-danger" : "border-line bg-card",
                )}
                title={u.error}
              >
                {u.status === "uploading" ? <Loader2 size={13} className="animate-spin" /> : <FileText size={13} />}
                <span className="truncate">{u.status === "error" ? `${u.name}: ${u.error}` : u.name}</span>
                <button type="button" onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))} aria-label="Remove">
                  <X size={13} />
                </button>
              </span>
            ))}
          </div>
        )}
        <form
          className="flex items-end gap-2 border-t border-line px-3 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={!online}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-cream"
            aria-label="Attach files"
            title="Attach images, PDFs or text files (you can also paste or drop them)"
          >
            <Paperclip size={20} />
          </button>
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
            onPaste={(e) => {
              // A copied picture or file becomes an attachment; copied text pastes as usual.
              const files = Array.from(e.clipboardData.items)
                .filter((i) => i.kind === "file")
                .map((i) => i.getAsFile())
                .filter((f): f is File => !!f);
              if (!files.length) return;
              e.preventDefault();
              addFiles(files.map(pastedName));
            }}
            placeholder={online ? "Ask Pip anything…" : "Offline"}
            disabled={!online}
            className="max-h-32 min-h-11 flex-1 resize-none rounded-3xl border border-line bg-card px-4 py-2.5 text-[15px] outline-none focus:border-coral"
          />
          <button
            type="submit"
            disabled={!online || busy || uploading || (!input.trim() && ready.length === 0)}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-coral text-white disabled:opacity-40"
            aria-label="Send"
          >
            <ArrowUp size={20} />
          </button>
        </form>
      </div>
    </div>
    </>
  );
}
