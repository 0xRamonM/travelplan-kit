import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AppNotification, Checklist, Deadline, Expense, InboxEmail, Item, ItemInput, Me, Trip, User } from "../../shared/items.js";
import type { PlaceIdeas, Suggestion } from "../../shared/places.js";
import type { Rates } from "../../shared/budget.js";
import type { PasskeyInfo } from "../../shared/auth.js";
import { reportNetwork } from "./network.js";
import { ApiError, ensureUnlocked, lockedByServer, signedOutElsewhere } from "./session.js";

export { ApiError };

/** Every call to the server goes through here, so none can slip past the lock. */
export async function request(path: string, init?: RequestInit): Promise<Response> {
  await ensureUnlocked();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { credentials: "same-origin", ...init });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    reportNetwork(false);
    throw new ApiError(0, "You're offline");
  }
  // A response of any kind (even an error page) means the network works,
  // unless it's the platform telling us it couldn't reach the app.
  reportNetwork(res.status !== 502 && res.status !== 503 && res.status !== 504);
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) void signedOutElsewhere();
  if (res.status === 423) lockedByServer();
  throw new ApiError(res.status, typeof body.error === "string" ? body.error : `Request failed (${res.status})`, body);
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await request(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  return res.json() as Promise<T>;
}

const json = (body: unknown) => JSON.stringify(body);

export type Bootstrap = { trip: Trip; users: User[]; me: Me; inboundAddress: string | null; pushKey: string | null };

export const useBootstrap = () => useQuery({ queryKey: ["bootstrap"], queryFn: () => api<Bootstrap>("/bootstrap") });
export const useItems = () => useQuery({ queryKey: ["items"], queryFn: () => api<Item[]>("/items") });
export const useExpenses = () => useQuery({ queryKey: ["expenses"], queryFn: () => api<Expense[]>("/expenses") });
export const useRates = () =>
  useQuery({
    queryKey: ["rates"],
    queryFn: () => api<{ base: string; rates: Rates | null }>("/rates"),
    staleTime: 6 * 3600 * 1000,
  });

export function useSaveItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id?: string; data: ItemInput }) =>
      id
        ? api<Item>(`/items/${id}`, { method: "PATCH", body: json(data) })
        : api<Item>("/items", { method: "POST", body: json(data) }),
    onSuccess: (item) => {
      qc.setQueryData<Item[]>(["items"], (old) => {
        if (!old) return [item];
        const i = old.findIndex((o) => o.id === item.id);
        return i === -1 ? [...old, item] : old.map((o) => (o.id === item.id ? item : o));
      });
      qc.invalidateQueries({ queryKey: ["items"] });
    },
  });
}

export function useDeleteItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/items/${id}`, { method: "DELETE" }),
    onSuccess: (_r, id) => {
      qc.setQueryData<Item[]>(["items"], (old) => old?.filter((o) => o.id !== id));
    },
  });
}

export function useSaveExpense() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id?: string; data: Partial<Expense> }) =>
      id
        ? api<Expense>(`/expenses/${id}`, { method: "PATCH", body: json(data) })
        : api<Expense>("/expenses", { method: "POST", body: json(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["expenses"] }),
  });
}

export function useDeleteExpense() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/expenses/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["expenses"] }),
  });
}

export function useSaveTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Trip>) => api<Trip>("/trip", { method: "PATCH", body: json(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bootstrap"] });
      qc.invalidateQueries({ queryKey: ["rates"] });
    },
  });
}

export const useInbox = () =>
  useQuery({
    queryKey: ["inbox"],
    queryFn: () => api<InboxEmail[]>("/inbox"),
    // New mail arrives server-side; refetch whenever the Inbox is opened.
    staleTime: 0,
    // Poll quickly while an email is being read, slowly otherwise.
    refetchInterval: (q) => (q.state.data?.some((e) => e.status === "processing") ? 4000 : 60000),
  });

export const pendingCount = (emails: InboxEmail[] | undefined) =>
  (emails ?? []).reduce((n, e) => n + e.proposals.filter((p) => p.state === "pending").length, 0);

export function useInboxAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, index }: { id: string; action: "dismiss" | "retry" | "archive"; index?: number }) =>
      api(action === "dismiss" ? `/inbox/${id}/proposals/${index}/dismiss` : `/inbox/${id}/${action}`, { method: "POST" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["inbox"] }),
  });
}

/** Approve a proposal: the server creates the item and links it to the email. */
export function useApproveProposal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, index, data }: { id: string; index: number; data: ItemInput }) =>
      api<{ email: InboxEmail; item: Item }>(`/inbox/${id}/proposals/${index}/approve`, { method: "POST", body: json(data) }),
    onSuccess: ({ email, item }) => {
      qc.setQueryData<InboxEmail[]>(["inbox"], (old) => old?.map((e) => (e.id === email.id ? email : e)));
      qc.setQueryData<Item[]>(["items"], (old) => (old ? [...old, item] : [item]));
      qc.invalidateQueries({ queryKey: ["items"] });
      qc.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
}

/** Reopen an alert that an email ticked off by mistake. */
export function useUndoResolved() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, index }: { id: string; index: number }) => api<InboxEmail>(`/inbox/${id}/resolved/${index}/undo`, { method: "POST" }),
    onSuccess: (email) => {
      qc.setQueryData<InboxEmail[]>(["inbox"], (old) => old?.map((e) => (e.id === email.id ? email : e)));
      qc.invalidateQueries({ queryKey: ["checklists"] });
      qc.invalidateQueries({ queryKey: ["deadlines"] });
    },
  });
}

// ---- Ideas by place ----

export type PlaceIdeasRow = PlaceIdeas & { key: string };
type IdeasResponse = { naming: boolean; places: PlaceIdeasRow[] };

export const useIdeas = () =>
  useQuery({
    queryKey: ["ideas"],
    queryFn: () => api<IdeasResponse>("/ideas"),
    staleTime: 0,
    // Quick while something is being worked on in the background
    refetchInterval: (q) => (q.state.data?.naming || q.state.data?.places.some((p) => p.status === "running") ? 4000 : false),
  });

export function useGenerateIdeas() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) => api("/ideas/generate", { method: "POST", body: json({ key }) }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["ideas"] }),
  });
}

export function useDecideSuggestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, id, state }: { key: string; id: string; state: Suggestion["state"] }) =>
      api<PlaceIdeasRow>(`/ideas/suggestions/${id}`, { method: "POST", body: json({ key, state }) }),
    onSuccess: (row) => {
      qc.setQueryData<IdeasResponse>(["ideas"], (old) => old && { ...old, places: old.places.map((p) => (p.key === row.key ? row : p)) });
      qc.invalidateQueries({ queryKey: ["items"] });
    },
  });
}

// ---- Deadline radar ----

export const useDeadlines = () => useQuery({ queryKey: ["deadlines"], queryFn: () => api<Deadline[]>("/deadlines") });

export function useDeadlineActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["deadlines"] });
  return {
    add: useMutation({
      mutationFn: (data: { itemId: string; kind: Deadline["kind"]; dueLocal: string; dueTz?: string | null; label?: string | null }) =>
        api<Deadline>("/deadlines", { method: "POST", body: json(data) }),
      onSuccess: done,
    }),
    setStatus: useMutation({
      mutationFn: ({ id, status }: { id: string; status: Deadline["status"] }) =>
        api<Deadline>(`/deadlines/${id}`, { method: "PATCH", body: json({ status }) }),
      onMutate: ({ id, status }) => {
        qc.setQueryData<Deadline[]>(["deadlines"], (old) => old?.map((d) => (d.id === id ? { ...d, status } : d)));
      },
      onSettled: done,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api(`/deadlines/${id}`, { method: "DELETE" }),
      onSuccess: done,
    }),
  };
}

export const useChecklists = () => useQuery({ queryKey: ["checklists"], queryFn: () => api<Checklist[]>("/checklists") });

export function useToggleStep() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, stepId }: { id: string; stepId: string }) =>
      api<Checklist>(`/checklists/${id}/steps/${stepId}/toggle`, { method: "POST" }),
    onSuccess: (c) => qc.setQueryData<Checklist[]>(["checklists"], (old) => old?.map((x) => (x.id === c.id ? c : x))),
  });
}

export const useNotifications = () =>
  useQuery({ queryKey: ["notifications"], queryFn: () => api<AppNotification[]>("/notifications"), refetchInterval: 5 * 60_000 });

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api("/notifications/read", { method: "POST" }),
    onSuccess: () =>
      qc.setQueryData<AppNotification[]>(["notifications"], (old) => old?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() }))),
  });
}

export function useRemoveProposal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, index }: { id: string; index: number }) => api<InboxEmail>(`/inbox/${id}/proposals/${index}/remove`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["items"] });
    },
  });
}

export function useSaveMe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { tz?: string; notifyPrefs?: Record<string, boolean> }) => api("/me", { method: "PATCH", body: json(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bootstrap"] }),
  });
}

export type PipMemory = { path: string; content: string; updatedBy: string | null; updatedAt: string };

export const useMemories = () => useQuery({ queryKey: ["memories"], queryFn: () => api<PipMemory[]>("/memories") });

export function useMemoryActions() {
  const qc = useQueryClient();
  const onSuccess = (data: PipMemory[]) => qc.setQueryData(["memories"], data);
  return {
    save: useMutation({
      mutationFn: (m: { path: string; content: string }) => api<PipMemory[]>("/memories", { method: "PUT", body: json(m) }),
      onSuccess,
    }),
    remove: useMutation({
      mutationFn: (path: string) => api<PipMemory[]>(`/memories?path=${encodeURIComponent(path)}`, { method: "DELETE" }),
      onSuccess,
    }),
  };
}

export const usePasskeys = () => useQuery({ queryKey: ["passkeys"], queryFn: () => api<PasskeyInfo[]>("/passkeys") });

export type ChatHistory = { messages: { role: "user" | "assistant"; text: string; tools: string[]; files: string[] }[] };
export const chatHistory = { queryKey: ["chat"], queryFn: () => api<ChatHistory>("/chat") };
