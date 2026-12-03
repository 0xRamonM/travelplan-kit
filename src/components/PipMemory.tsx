import { useState } from "react";
import { ChevronDown, Pencil, Plus, Trash2 } from "lucide-react";
import { useBootstrap, useMemories, useMemoryActions, type PipMemory } from "../lib/api.js";
import { Button, cx, Input } from "./ui.js";

const ROOT = "/memories/";
const shortName = (path: string) => path.replace(ROOT, "").replace(/\.md$/, "").replace(/[-_]/g, " ");

function MemoryFile({ m }: { m: PipMemory }) {
  const { data: boot } = useBootstrap();
  const { save, remove } = useMemoryActions();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.content);
  const who = boot?.users.find((u) => u.id === m.updatedBy)?.name;
  const when = new Date(m.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

  return (
    <li className="flex flex-col gap-2 rounded-2xl bg-white/80 p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-semibold capitalize">{shortName(m.path)}</div>
          <div className="text-xs text-ink-soft">
            Updated {when}
            {who ? ` · while talking with ${who}` : ""}
          </div>
        </div>
        {!editing && (
          <>
            <button aria-label="Edit note" onClick={() => setEditing(true)} className="rounded-full p-2 text-ink-soft hover:bg-cream">
              <Pencil size={16} />
            </button>
            <button
              aria-label="Delete note"
              onClick={() => confirm(`Delete "${shortName(m.path)}"? Pip will forget it.`) && remove.mutate(m.path)}
              className="rounded-full p-2 text-ink-soft hover:bg-cream"
            >
              <Trash2 size={16} />
            </button>
          </>
        )}
      </div>
      {editing ? (
        <>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={Math.min(14, Math.max(4, text.split("\n").length + 1))}
            className="w-full rounded-xl border border-line bg-paper p-3 font-mono text-sm"
          />
          {save.error && <p className="text-sm text-[#c2410c]">{save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => (setText(m.content), setEditing(false))}>
              Cancel
            </Button>
            <Button needsNet size="sm" disabled={save.isPending} onClick={() => save.mutate({ path: m.path, content: text }, { onSuccess: () => setEditing(false) })}>
              Save
            </Button>
          </div>
        </>
      ) : (
        <p className="whitespace-pre-wrap break-words text-sm text-ink">{m.content || "(empty)"}</p>
      )}
    </li>
  );
}

function NewNote({ onDone }: { onDone: () => void }) {
  const { save } = useMemoryActions();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return (
    <form
      className="flex flex-col gap-2 rounded-2xl bg-white/80 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (slug) save.mutate({ path: `${ROOT}${slug}.md`, content: text }, { onSuccess: onDone });
      }}
    >
      <Input value={name} placeholder="Note name, e.g. Food" onChange={(e) => setName(e.target.value)} />
      <textarea
        value={text}
        placeholder="Something Pip should always know, e.g. Sam doesn't eat seafood."
        onChange={(e) => setText(e.target.value)}
        rows={4}
        className="w-full rounded-xl border border-line bg-paper p-3 text-sm"
      />
      {save.error && <p className="text-sm text-[#c2410c]">{save.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button needsNet type="submit" size="sm" disabled={!slug || save.isPending}>
          Add
        </Button>
      </div>
    </form>
  );
}

export function PipMemorySection() {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const { data: memories } = useMemories();
  const count = memories?.length ?? 0;

  return (
    <section className="rounded-3xl border border-line bg-paper shadow-soft">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between px-5 py-4 text-left">
        <span>
          <span className="block font-display font-semibold">Pip's memory</span>
          <span className="text-sm text-ink-soft">
            {count ? `${count} note${count === 1 ? "" : "s"} Pip keeps about you both` : "What Pip remembers across chats"}
          </span>
        </span>
        <ChevronDown size={20} className={cx("text-ink-soft transition", open && "rotate-180")} />
      </button>
      {open && (
        <div className="flex flex-col gap-2 px-5 pb-5">
          <p className="text-sm text-ink-soft">
            Pip saves preferences, decisions and to-dos here as you chat, and reads them every time. You can edit or delete anything.
          </p>
          {count === 0 && !adding && <p className="rounded-2xl bg-cream px-4 py-3 text-sm text-ink-soft">Nothing yet. Tell Pip what you like and it'll remember.</p>}
          <ul className="flex flex-col gap-2">
            {memories?.map((m) => <MemoryFile key={m.path + m.updatedAt} m={m} />)}
          </ul>
          {adding ? (
            <NewNote onDone={() => setAdding(false)} />
          ) : (
            <Button variant="ghost" size="sm" className="self-start" onClick={() => setAdding(true)}>
              <Plus size={16} /> Add a note
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
