import { useEffect, useState } from "react";
import {
  CalendarDays,
  CalendarRange,
  Compass,
  Pause,
  Play,
  Settings2,
  Sun,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import appIcon from "@/assets/app-icon.png";
import { Hint } from "@/components/locus/hint";
import { Button } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api, onDashboardTab } from "@/lib/api";
import { formatClockFlat } from "@/lib/format";
import { isTypingTarget } from "@/lib/keyboard";
import { cn } from "@/lib/utils";
import { useTimerStore } from "@/stores/useTimerStore";
import { DailyView } from "./DailyView";
import { MonthlyView } from "./MonthlyView";
import { PatternsView } from "./PatternsView";
import { SettingsView } from "./SettingsView";
import { WeeklyView } from "./WeeklyView";

type NavTab = "daily" | "weekly" | "monthly" | "patterns" | "settings";

interface NavItem {
  id: NavTab;
  label: string;
  icon: LucideIcon;
  shortcut: string;
}

const INSIGHTS: NavItem[] = [
  { id: "daily", label: "Daily", icon: Sun, shortcut: "Ctrl+1" },
  { id: "weekly", label: "Weekly", icon: CalendarRange, shortcut: "Ctrl+2" },
  { id: "monthly", label: "Monthly", icon: CalendarDays, shortcut: "Ctrl+3" },
  { id: "patterns", label: "Patterns", icon: Compass, shortcut: "Ctrl+4" },
];

const PREFERENCES: NavItem[] = [{ id: "settings", label: "Settings", icon: Settings2, shortcut: "Ctrl+," }];

const ALL_ITEMS = [...INSIGHTS, ...PREFERENCES];

function isNavTab(t: string): t is NavTab {
  return ALL_ITEMS.some((i) => i.id === t);
}

export function DashboardApp() {
  const [active, setActive] = useState<NavTab>("daily");
  const activeItem = ALL_ITEMS.find((i) => i.id === active) ?? INSIGHTS[0];

  useEffect(() => {
    document.title = `${activeItem.label} · Locus`;
  }, [activeItem]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void api
      .getDashboardTab()
      .then((t) => isNavTab(t) && setActive(t))
      .catch(() => undefined);
    void onDashboardTab((t) => isNavTab(t) && setActive(t)).then((fn) => {
      unlisten = fn;
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget() || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const map: Record<string, NavTab> = {
        "1": "daily",
        "2": "weekly",
        "3": "monthly",
        "4": "patterns",
        "5": "settings",
        ",": "settings",
      };
      const target = map[e.key];
      if (target) {
        e.preventDefault();
        setActive(target);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unlisten?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <TooltipProvider>
      <SidebarProvider className="h-svh">
        <Sidebar variant="inset" collapsible="icon">
          <SidebarHeader>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton size="lg" className="pointer-events-none">
                  <img
                    src={appIcon}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                    className="size-8 shrink-0 select-none"
                  />
                  <span className="truncate text-sm font-semibold">Locus</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarHeader>

          <SidebarContent>
            <NavGroup items={INSIGHTS} active={active} onSelect={setActive} />
            <NavGroup items={PREFERENCES} active={active} onSelect={setActive} className="mt-auto" />
          </SidebarContent>

          <SidebarFooter>
            <LiveSessionCard />
          </SidebarFooter>
          <SidebarRail />
        </Sidebar>

        <SidebarInset className="min-w-0 overflow-hidden">
          <header className="flex h-12 shrink-0 items-center px-4">
            <Hint label="Toggle sidebar" shortcut="Ctrl+B" side="bottom" align="start">
              <SidebarTrigger className="-ml-1 text-muted-foreground" />
            </Hint>
          </header>

          <div id="dashboard-main" className="flex-1 overflow-y-auto">
            <div key={active} className="animate-enter mx-auto w-full max-w-6xl px-6 pt-2 pb-8 lg:px-8">
              {active === "daily" && <DailyView />}
              {active === "weekly" && <WeeklyView />}
              {active === "monthly" && <MonthlyView />}
              {active === "patterns" && <PatternsView />}
              {active === "settings" && <SettingsView />}
            </div>
          </div>
        </SidebarInset>
      </SidebarProvider>
      <Toaster position="bottom-right" />
    </TooltipProvider>
  );
}

function NavGroup({
  items,
  active,
  onSelect,
  className,
}: {
  items: NavItem[];
  active: NavTab;
  onSelect: (t: NavTab) => void;
  className?: string;
}) {
  return (
    <SidebarGroup className={className}>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((item) => (
            <SidebarMenuItem key={item.id}>
              <SidebarMenuButton
                isActive={active === item.id}
                tooltip={item.label}
                onClick={() => onSelect(item.id)}
                className="group/nav"
              >
                <item.icon />
                <span>{item.label}</span>
                <KbdGroup className="ml-auto opacity-0 transition-opacity group-hover/nav:opacity-100 group-data-[collapsible=icon]:hidden">
                  <Kbd>{item.shortcut.replace("Ctrl+", "^")}</Kbd>
                </KbdGroup>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** Compact live view of the running timer so the dashboard never hides session state. */
function LiveSessionCard() {
  const { snapshot, init, setSnapshot } = useTimerStore();

  useEffect(() => {
    let un: (() => void) | undefined;
    void init().then((fn) => {
      un = fn;
    });
    return () => un?.();
  }, [init]);

  const phase = snapshot?.phase ?? "idle";
  const isIdle = phase === "idle";
  const isPaused = phase === "paused";
  const isBreak = phase === "runningBreak" || (isPaused && snapshot?.kind !== "focus");
  const isOvertime = phase === "overtimeFocus";
  const isAway = phase === "awayPrompt";

  const seconds = isOvertime
    ? (snapshot?.overtimeSec ?? 0)
    : (snapshot?.remainingSec ?? snapshot?.elapsedSec ?? 0);

  const status = isIdle
    ? null
    : isAway
      ? "Away"
      : isPaused
        ? "Paused"
        : isOvertime
          ? "In overtime"
          : isBreak
            ? "On a break"
            : "Focusing";

  const dot = isIdle
    ? "bg-muted-foreground/50"
    : isPaused || isAway
      ? "bg-overtime"
      : isOvertime
        ? "bg-overtime"
        : isBreak
          ? "bg-break"
          : snapshot?.mode === "free"
            ? "bg-free"
            : "bg-focus";

  return (
    <div className="rounded-lg bg-sidebar-accent/60 p-3 group-data-[collapsible=icon]:hidden">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          {status && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className={cn("size-1.5 rounded-full", dot)} />
              {status}
            </div>
          )}
          <div className="mt-0.5 text-lg font-semibold tracking-tight tabular">
            {isIdle
              ? snapshot?.mode === "free"
                ? "Flow"
                : (snapshot?.presetName ?? "—")
              : `${isOvertime ? "+" : ""}${formatClockFlat(seconds)}`}
          </div>
        </div>
        {!isAway && (
          <div className="flex items-center gap-1">
            {!isIdle && (
              <Hint label="Discard session" side="top">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  aria-label="Discard session"
                  onClick={async () => {
                    const label = isBreak ? "break" : "focus session";
                    setSnapshot(await api.discardSession());
                    toast(`Discarded ${label}`, {
                      duration: 6000,
                      action: {
                        label: "Undo",
                        onClick: async () => {
                          setSnapshot(await api.restoreDiscardedSession());
                          toast.success("Restored session", { duration: 2000 });
                        },
                      },
                    });
                  }}
                >
                  <Trash2 />
                </Button>
              </Hint>
            )}
            <Button
              size="icon-sm"
              variant={isIdle ? "default" : "secondary"}
              aria-label={isIdle ? "Start focus" : isPaused ? "Resume" : "Pause"}
              onClick={async () => {
                const next = isIdle
                  ? await api.startFocus(snapshot?.presetId, snapshot?.activeTaskId)
                  : await api.togglePause();
                setSnapshot(next);
              }}
            >
              {isIdle || isPaused ? <Play className="fill-current" /> : <Pause className="fill-current" />}
            </Button>
          </div>
        )}
      </div>
      {snapshot?.activeTaskTitle && !isIdle && (
        <p className="mt-1.5 truncate text-xs text-muted-foreground" title={snapshot.activeTaskTitle}>
          {snapshot.activeTaskTitle}
        </p>
      )}
    </div>
  );
}
