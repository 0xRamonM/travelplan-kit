import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { BookHeart, CalendarDays, FolderLock, Inbox, Lightbulb, PanelLeftClose, PanelLeftOpen, PiggyBank, Settings2 } from "lucide-react";
import { useBootstrap, useChecklists, useDeadlines, useItems, useNotifications, useSaveMe, type Bootstrap } from "./lib/api.js";
import { useOnline } from "./lib/network.js";
import { fmtDate } from "./lib/format.js";
import { nightsBetween } from "../shared/time.js";
import { LoginPage } from "./pages/LoginPage.js";
import { CalendarPage } from "./pages/CalendarPage.js";
import { DiaryPage } from "./pages/DiaryPage.js";
import { IdeasPage } from "./pages/IdeasPage.js";
import { BudgetPage } from "./pages/BudgetPage.js";
import { InboxPage } from "./pages/InboxPage.js";
import { DocumentsPage } from "./pages/DocumentsPage.js";
import { encryptedPersister, useOfflineCopy } from "./lib/offline.js";
import { signOut, skipFaceId, useSession } from "./lib/session.js";
import { unsent, useDiarySync } from "./lib/diary.js";
import { loadDocuments } from "./lib/vault.js";
import { FaceIdSetup, LockScreen } from "./pages/LockScreen.js";
import { ChatPanel } from "./components/ChatPanel.js";
import { SettingsPage } from "./pages/SettingsPage.js";
import { ForwardAddress } from "./components/ForwardAddress.js";
import { Avatar, Sheet, cx } from "./components/ui.js";

type Tab = "calendar" | "diary" | "ideas" | "budget" | "documents" | "inbox" | "settings";
const TABS: { id: Tab; label: string; icon: typeof CalendarDays }[] = [
  { id: "calendar", label: "Calendar", icon: CalendarDays },
  { id: "diary", label: "Diary", icon: BookHeart },
  { id: "ideas", label: "Ideas", icon: Lightbulb },
  { id: "budget", label: "Budget", icon: PiggyBank },
  { id: "documents", label: "Documents", icon: FolderLock },
  { id: "inbox", label: "Inbox", icon: Inbox },
];

function CountBadge({ n, className }: { n: number; className?: string }) {
  if (!n) return null;
  return (
    <span className={cx("grid h-5 min-w-5 place-items-center rounded-full bg-coral px-1 text-[11px] font-bold leading-none text-white", className)}>
      {n > 9 ? "9+" : n}
    </span>
  );
}

const tabFromHash = (): Tab => {
  const h = window.location.hash.replace("#", "");
  return h === "settings" || TABS.some((t) => t.id === h) ? (h as Tab) : "calendar";
};

function Countdown({ trip }: { trip: Bootstrap["trip"] }) {
  const today = new Date().toISOString().slice(0, 10);
  let text: string;
  if (today < trip.startDate) {
    const n = nightsBetween(today, trip.startDate);
    text = `${n} day${n === 1 ? "" : "s"} to go`;
  } else if (!trip.endDate || today <= trip.endDate) {
    text = `day ${nightsBetween(trip.startDate, today) + 1}`;
  } else {
    text = "home again";
  }
  return (
    <span className="inline-block -rotate-3 rounded-lg border-2 border-coral px-2 py-0.5 font-display text-sm font-semibold text-coral">
      {text}
    </span>
  );
}

function OfflineBanner({ syncedAt }: { syncedAt: number }) {
  const when = syncedAt
    ? new Date(syncedAt).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "never";
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-2xl border border-dashed border-ink/20 bg-card/80 px-4 py-2 text-sm">
      <span className="font-bold">Offline · last synced {when}</span>
      <span className="text-ink-soft">The diary saves for later; other changes need a connection.</span>
    </div>
  );
}

const SIDEBAR_KEY = "tp:sidebarCollapsed";

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

function Shell() {
  const { data: boot } = useBootstrap();
  const { data: notifications } = useNotifications();
  // Fetched on every online open so item details (deadlines, checklists) work offline too.
  useDeadlines();
  useChecklists();
  const { dataUpdatedAt } = useItems();
  const online = useOnline();
  const toReview = (notifications ?? []).filter((n) => !n.readAt).length;
  const saveMe = useSaveMe();
  // Reminders go out at 9:00 in the phone's time zone; keep the server's copy current.
  const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(() => {
    if (boot && deviceTz && boot.me.tz !== deviceTz) saveMe.mutate({ tz: deviceTz });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot?.me.tz, deviceTz]);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [chatOpen, setChatOpen] = useState(false);
  // Budget is a desktop page. Phones (either orientation) fall back to the calendar.
  const narrow = useMediaQuery("(max-width: 639px), (pointer: coarse) and (max-height: 500px)");
  // Documents live under the calendar on a phone, so they don't need a tab there.
  const tabs = narrow ? TABS.filter((t) => t.id !== "budget" && t.id !== "documents") : TABS;
  // Everything, on this device, for when there's no signal
  useOfflineCopy(online);
  useDiarySync(online);
  useEffect(() => void loadDocuments(), []);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = (t: Tab) => {
    window.location.hash = t;
    setTab(t);
  };

  const toggleSidebar = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, c ? "0" : "1");
      } catch {
        /* storage unavailable */
      }
      return !c;
    });

  if (!boot) {
    return <div className="grid h-full place-items-center text-4xl bob">🧭</div>;
  }
  const { trip, users } = boot;

  return (
    <div className="flex min-h-full">
      {/* Sidebar (tablet and up) */}
      <aside
        className={cx(
          "sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-paper/80 py-4 backdrop-blur transition-[width] duration-200 sm:flex",
          collapsed ? "w-[72px] px-3" : "w-56 px-4",
        )}
      >
        <div className={cx("mb-6 flex items-center gap-2", collapsed && "justify-center")}>
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-coral-soft text-xl">✈️</span>
          {!collapsed && <span className="truncate font-display text-lg font-semibold">Travel Plan</span>}
        </div>
        <nav className="flex flex-col gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => go(t.id)}
              title={collapsed ? t.label : undefined}
              className={cx(
                "relative flex items-center gap-3 rounded-2xl py-2.5 font-bold transition",
                collapsed ? "justify-center px-0" : "px-3",
                tab === t.id ? "bg-card text-ink shadow-soft" : "text-ink-soft hover:bg-card/60 hover:text-ink",
              )}
            >
              <t.icon size={20} className="shrink-0" />
              {!collapsed && <span className="flex-1 text-left">{t.label}</span>}
              {t.id === "inbox" && <CountBadge n={toReview} className={collapsed ? "absolute -top-1 -right-1" : ""} />}
            </button>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-2">
          <div className={cx("flex", collapsed ? "flex-col items-center gap-1" : "-space-x-2 px-1")}>
            {users.map((u) => (
              <Avatar key={u.id} name={u.name} color={u.color} size={30} />
            ))}
          </div>
          <button
            onClick={() => go("settings")}
            className={cx(
              "flex items-center gap-3 rounded-2xl py-2 font-bold transition",
              collapsed ? "justify-center" : "px-3",
              tab === "settings" ? "bg-card text-ink shadow-soft" : "text-ink-soft hover:bg-card/60 hover:text-ink",
            )}
            title="Settings"
          >
            <Settings2 size={20} />
            {!collapsed && "Settings"}
          </button>
          <button
            onClick={toggleSidebar}
            className={cx("flex items-center gap-3 rounded-2xl py-2 font-bold text-ink-soft hover:bg-card/60 hover:text-ink", collapsed ? "justify-center" : "px-3")}
            title={collapsed ? "Expand" : "Collapse"}
          >
            {collapsed ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
            {!collapsed && "Collapse"}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col px-4 pb-28 sm:px-6 sm:pb-10">
        <header className="flex items-center justify-between gap-3 py-4 sm:py-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="truncate font-display text-[26px] font-bold leading-none sm:text-3xl">{trip.name}</h1>
              <Countdown trip={trip} />
            </div>
            <div className="mt-1.5 text-sm font-semibold text-ink-soft">
              from {fmtDate(trip.startDate, { day: "numeric", month: "short", year: "numeric" })}
              {trip.endDate && ` to ${fmtDate(trip.endDate, { day: "numeric", month: "short", year: "numeric" })}`}
            </div>
          </div>
          <ForwardAddress compact className="hidden shrink-0 sm:flex" />
          <button onClick={() => go("settings")} className="rounded-full p-2 text-ink-soft hover:bg-card sm:hidden" aria-label="Settings">
            <Settings2 size={20} />
          </button>
        </header>

        {!online && <OfflineBanner syncedAt={dataUpdatedAt} />}

        <main className="flex-1">
          {tab === "calendar" && <CalendarPage />}
          {tab === "diary" && <DiaryPage />}
          {tab === "ideas" && <IdeasPage />}
          {tab === "budget" && (narrow ? <CalendarPage /> : <BudgetPage />)}
          {tab === "documents" && <DocumentsPage onBack={() => go("calendar")} />}
          {tab === "inbox" && <InboxPage />}
          {tab === "settings" && <SettingsPage onLogout={() => (!unsent() || confirm("Some diary entries on this phone haven't been uploaded yet. Sign out and lose them?")) && void signOut()} />}
        </main>
      </div>

      {/* Pip launcher */}
      <button
        onClick={() => setChatOpen(true)}
        className={cx(
          "fixed z-40 hidden items-center gap-2 rounded-full bg-ink py-2.5 pr-5 pl-3 font-bold text-on-ink shadow-pop transition hover:-translate-y-0.5 sm:flex sm:right-6 sm:bottom-6",
          chatOpen && "sm:hidden",
        )}
      >
        <span className="grid h-8 w-8 place-items-center rounded-full bg-coral-soft text-lg">🐦</span> Ask Pip
      </button>

      {/* Phone tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-50 border-t border-line bg-paper/95 backdrop-blur pb-safe sm:hidden">
        <div className="grid h-[60px] grid-cols-5">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setChatOpen(false);
                go(t.id);
              }}
              className={cx(
                "relative flex flex-col items-center justify-center gap-0.5 text-xs font-bold",
                tab === t.id || (tab === "documents" && t.id === "calendar") ? "text-coral" : "text-ink-soft",
              )}
            >
              <t.icon size={22} />
              {t.id === "inbox" && <CountBadge n={toReview} className="absolute top-1 left-1/2 ml-1.5" />}
              {t.label}
            </button>
          ))}
          <button
            onClick={() => setChatOpen((o) => !o)}
            className={cx("flex flex-col items-center justify-center gap-0.5 text-xs font-bold", chatOpen ? "text-coral" : "text-ink-soft")}
          >
            <span className="text-[20px] leading-[22px]">🐦</span>
            Pip
          </button>
        </div>
      </nav>

      <ChatPanel open={chatOpen} onClose={() => setChatOpen(false)} />
    </div>
  );
}

/** The unlocked app. Its data lives only as long as this component: locking removes it from memory. */
function OpenApp({ children }: { children: ReactNode }) {
  const { protected: keep } = useSession();
  const [{ client, persister }] = useState(() => ({
    client: new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 30_000,
          // Never garbage-collect: the trip must survive offline cold starts. (A
          // finite gcTime over ~24.8 days overflows setTimeout and fires at once.)
          gcTime: Infinity,
          refetchOnWindowFocus: true,
          // Offline (status 0) or 4xx: don't hammer; the network watcher refetches when we're back.
          retry: (count, err) => count < 2 && !(err instanceof Error && "status" in err && (err as { status: number }).status < 500),
          networkMode: "offlineFirst",
        },
      },
    }),
    persister: keep ? encryptedPersister() : null,
  }));
  useEffect(() => () => persister?.stop(), [persister]);

  if (!persister) return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return (
    <PersistQueryClientProvider
      client={client}
      persistOptions={{
        persister,
        maxAge: Infinity,
        buster: "v2",
        // Keep anything that has data, even after a failed offline refresh
        // (React Query marks those "error", and the default would drop them).
        dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.data !== undefined },
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
}

/** iOS photographs the app for the app switcher; hide the trip while it's in the background. */
function Cover() {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const on = () => setAway(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return away ? <div className="fixed inset-0 z-[80] bg-cream" /> : null;
}

export function App() {
  const session = useSession();

  if (session.phase === "starting") return <div className="grid h-full place-items-center text-4xl bob">🧭</div>;
  if (session.phase === "signedOut") return <LoginPage />;
  if (session.phase === "locked") return <LockScreen />;
  if (!session.protected && !session.skipped) return <FaceIdSetup onSkip={() => skipFaceId(true)} />;
  return (
    <OpenApp key={`${session.opened}`}>
      <Shell />
      {session.protected && <Cover />}
    </OpenApp>
  );
}
