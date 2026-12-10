import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Calendar,
  CalendarDays,
  Compass,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sun,
} from "lucide-react";
import { FocusGlyph } from "../../components/ui/FocusGlyph";
import { Tooltip } from "../../components/ui/Tooltip";
import { api, onDashboardTab } from "../../lib/api";
import { DailyView } from "./DailyView";
import { MonthlyView } from "./MonthlyView";
import { PatternsView } from "./PatternsView";
import { SettingsView } from "./SettingsView";
import { WeeklyView } from "./WeeklyView";

type NavTab = "daily" | "weekly" | "monthly" | "patterns" | "settings";

const TAB_TITLES: Record<NavTab, string> = {
  daily: "Locus — Daily focus log",
  weekly: "Locus — Weekly review",
  monthly: "Locus — Monthly trajectory",
  patterns: "Locus — Focus patterns",
  settings: "Locus — Settings & rules",
};

function isNavTab(t: string): t is NavTab {
  return t === "daily" || t === "weekly" || t === "monthly" || t === "patterns" || t === "settings";
}

export function DashboardApp() {
  const [active, setActive] = useState<NavTab>("daily");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [pillRect, setPillRect] = useState<{ top: number; height: number; ready: boolean }>({
    top: 0,
    height: 36,
    ready: false,
  });

  const navRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Partial<Record<NavTab, HTMLButtonElement | null>>>({});

  useEffect(() => {
    document.title = TAB_TITLES[active];
  }, [active]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    void api
      .getDashboardTab()
      .then((t) => {
        if (isNavTab(t)) setActive(t);
      })
      .catch(() => {
        // default daily
      });

    void onDashboardTab((t) => {
      if (isNavTab(t)) setActive(t);
    }).then((fn) => {
      unlisten = fn;
    });

    const onKeyDown = (e: KeyboardEvent) => {
      const target = document.activeElement as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;

      const key = e.key.toLowerCase();
      if (key === "1") {
        e.preventDefault();
        setActive("daily");
      } else if (key === "2") {
        e.preventDefault();
        setActive("weekly");
      } else if (key === "3") {
        e.preventDefault();
        setActive("monthly");
      } else if (key === "4") {
        e.preventDefault();
        setActive("patterns");
      } else if (key === "5" || key === ",") {
        e.preventDefault();
        setActive("settings");
      } else if (key === "b") {
        e.preventDefault();
        setSidebarCollapsed((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      unlisten?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const analyticsItems: Array<{ id: NavTab; label: string; icon: typeof Sun; shortcut: string }> = [
    { id: "daily", label: "Daily", icon: Sun, shortcut: "Ctrl+1" },
    { id: "weekly", label: "Weekly", icon: Calendar, shortcut: "Ctrl+2" },
    { id: "monthly", label: "Monthly", icon: CalendarDays, shortcut: "Ctrl+3" },
    { id: "patterns", label: "Patterns", icon: Compass, shortcut: "Ctrl+4" },
  ];

  const preferenceItems: Array<{ id: NavTab; label: string; icon: typeof Sun; shortcut: string }> = [
    { id: "settings", label: "Settings & rules", icon: Settings, shortcut: "Ctrl+," },
  ];

  const navGroups = [
    { label: "Analytics", items: analyticsItems },
    { label: "Preferences", items: preferenceItems },
  ];

  useLayoutEffect(() => {
    const navEl = navRef.current;
    const btnEl = itemRefs.current[active];
    if (!navEl || !btnEl || sidebarCollapsed) return;

    const updateRect = () => {
      const top = btnEl.offsetTop;
      const height = btnEl.offsetHeight || 36;
      setPillRect({ top, height, ready: true });
    };

    updateRect();
    const ro = new ResizeObserver(updateRect);
    ro.observe(navEl);
    return () => ro.disconnect();
  }, [active, sidebarCollapsed]);

  return (
    <div className="min-h-screen bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)] flex flex-col md:flex-row">
      <a
        href="#dashboard-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-3 focus:py-1.5 focus:rounded-lg focus:bg-white focus:text-[#0c0c0d] focus:text-xs focus:font-semibold"
      >
        Skip to main content
      </a>

      {/* Sidebar / Top Nav on narrow widths */}
      {!sidebarCollapsed && (
        <aside className="w-full md:w-56 border-b md:border-b-0 md:border-r border-[var(--color-border-subtle)] bg-[var(--color-bg-sidebar)] p-3 md:p-4 flex flex-col justify-between shrink-0 gap-3 md:gap-0">
          <div className="flex md:flex-col items-center md:items-stretch justify-between md:justify-start gap-3 md:gap-5 min-w-0">
            <div className="flex items-center justify-between gap-2 px-2 md:px-2.5 md:pt-1 shrink-0">
              <div className="flex items-center gap-2.5">
                <FocusGlyph className="w-4 h-4 text-white/90" />
                <span className="text-base font-semibold tracking-tight text-white">Locus</span>
              </div>
              <Tooltip content="Hide sidebar" shortcut="Ctrl+B" side="bottom" align="right">
                <button
                  type="button"
                  aria-label="Hide sidebar"
                  onClick={() => setSidebarCollapsed(true)}
                  className="btn-press-icon w-7 h-7 rounded-lg flex items-center justify-center text-[var(--color-text-muted)] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                >
                  <PanelLeftClose aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                </button>
              </Tooltip>
            </div>

            <nav
              ref={navRef}
              aria-label="Primary"
              className="relative flex md:block gap-1 md:gap-0 overflow-x-auto md:overflow-visible overscroll-contain min-w-0"
            >
              {pillRect.ready && (
                <div
                  aria-hidden="true"
                  style={{
                    transform: `translateY(${pillRect.top}px)`,
                    height: `${pillRect.height}px`,
                  }}
                  className="sidebar-active-pill hidden md:block pointer-events-none absolute left-0 right-0 top-0 rounded-xl bg-white/[0.09] border border-white/[0.1]"
                />
              )}
              {navGroups.map((group, gIdx) => (
                <div
                  key={group.label}
                  className={`flex md:block gap-1 md:gap-0 md:space-y-1 ${
                    gIdx > 0 ? "md:mt-4" : ""
                  }`}
                >
                  <div className="hidden md:block px-3 pb-1 text-[11px] font-medium text-[var(--color-text-muted)]">
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = active === item.id;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          itemRefs.current[item.id] = el;
                        }}
                        type="button"
                        aria-current={isActive ? "page" : undefined}
                        title={`${item.label} (${item.shortcut})`}
                        onClick={() => setActive(item.id)}
                        className={`btn-press relative z-10 shrink-0 md:w-full h-9 px-3 rounded-xl text-[12.5px] font-medium flex items-center gap-2.5 cursor-pointer border ${
                          isActive
                            ? "bg-white/[0.09] md:bg-transparent border-white/[0.1] md:border-transparent text-white"
                            : "border-transparent text-[var(--color-text-secondary)] hover:text-white hover:bg-white/[0.04]"
                        }`}
                      >
                        <Icon
                          aria-hidden="true"
                          strokeWidth={isActive ? 2 : 1.75}
                          className="w-4 h-4 shrink-0"
                        />
                        <span className="whitespace-nowrap">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </div>

          <div className="hidden md:block px-2 text-[11px] text-[var(--color-text-muted)] leading-relaxed">
            Local SQLite storage. Close this window to return to the floating pill.
          </div>
        </aside>
      )}

      {/* Main Content */}
      <main
        id="dashboard-main"
        tabIndex={-1}
        className="flex-1 p-4 sm:p-6 overflow-y-auto overscroll-contain outline-none min-w-0"
      >
        <div className="max-w-6xl mx-auto">
          {sidebarCollapsed && (
            <div className="mb-4">
              <Tooltip content="Show sidebar" shortcut="Ctrl+B" side="bottom" align="left">
                <button
                  type="button"
                  aria-label="Show sidebar"
                  onClick={() => setSidebarCollapsed(false)}
                  className="btn-press-icon h-8 px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--color-border-subtle)] inline-flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)] hover:text-white cursor-pointer"
                >
                  <PanelLeftOpen aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                  <span>Sidebar</span>
                </button>
              </Tooltip>
            </div>
          )}
          {active === "daily" && <DailyView />}
          {active === "weekly" && <WeeklyView />}
          {active === "monthly" && <MonthlyView />}
          {active === "patterns" && <PatternsView />}
          {active === "settings" && <SettingsView />}
        </div>
      </main>
    </div>
  );
}
