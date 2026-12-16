import { useEffect, useState } from "react";
import {
  CalendarDays,
  CalendarRange,
  Compass,
  PanelLeft,
  Settings2,
  Sun,
  type LucideIcon,
} from "lucide-react";
import appIcon from "@/assets/app-icon.png";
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
  useSidebar,
} from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api, onDashboardTab } from "@/lib/api";
import { isTypingTarget } from "@/lib/keyboard";
import { DailyView } from "./DailyView";
import { MonthlyView } from "./MonthlyView";
import { PatternsView } from "./PatternsView";
import { openSettingsSection, SettingsView } from "./SettingsView";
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

const SIDEBAR_OPEN_KEY = "locus.sidebarOpen";

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_OPEN_KEY) !== "false";
  } catch {
    return true;
  }
}

/** "Ctrl+1" -> ["Ctrl", "1"] */
function ShortcutKeys({ shortcut }: { shortcut: string }) {
  return (
    <KbdGroup>
      {shortcut.split("+").map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
    </KbdGroup>
  );
}

export function DashboardApp() {
  const [active, setActive] = useState<NavTab>("daily");
  const [sidebarOpen, setSidebarOpen] = useState(readSidebarOpen);
  const onSidebarOpenChange = (open: boolean) => {
    setSidebarOpen(open);
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, String(open));
    } catch {
      // storage unavailable; the choice just won't persist
    }
  };
  const activeItem = ALL_ITEMS.find((i) => i.id === active) ?? INSIGHTS[0];

  useEffect(() => {
    document.title = `${activeItem.label} · Locus`;
  }, [activeItem]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    // "settings:pill" opens Settings at the Pill section.
    const openTab = (value: string) => {
      const [tab, section] = value.split(":");
      if (!isNavTab(tab)) return;
      if (tab === "settings" && section) openSettingsSection(section);
      setActive(tab);
    };
    void api.getDashboardTab().then(openTab).catch(() => undefined);
    void onDashboardTab(openTab).then((fn) => {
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
      <SidebarProvider
        className="h-svh"
        open={sidebarOpen}
        onOpenChange={onSidebarOpenChange}
        style={{ "--sidebar-width": "14rem" } as React.CSSProperties}
      >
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
            <SidebarMenu>
              <SidebarMenuItem>
                <CollapseButton />
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
          <SidebarRail />
        </Sidebar>

        <SidebarInset className="min-w-0 overflow-hidden">
          <div id="dashboard-main" className="flex-1 overflow-y-auto">
            <div key={active} className="animate-enter mx-auto w-full max-w-6xl px-6 pt-7 pb-8 lg:px-8">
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
                tooltip={{
                  children: (
                    <>
                      <span>{item.label}</span>
                      <ShortcutKeys shortcut={item.shortcut} />
                    </>
                  ),
                }}
                onClick={() => onSelect(item.id)}
                className="group/nav relative"
              >
                <item.icon />
                <span className="truncate">{item.label}</span>
                <span className="pointer-events-none absolute right-2 opacity-0 transition-opacity group-hover/nav:opacity-100 group-focus-visible/nav:opacity-100 group-data-[collapsible=icon]:hidden">
                  <ShortcutKeys shortcut={item.shortcut} />
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function CollapseButton() {
  const { open, toggleSidebar } = useSidebar();
  const label = open ? "Collapse" : "Expand sidebar";
  return (
    <SidebarMenuButton
      onClick={toggleSidebar}
      tooltip={{
        children: (
          <>
            <span>{label}</span>
            <ShortcutKeys shortcut="Ctrl+B" />
          </>
        ),
      }}
      className="group/nav relative text-muted-foreground"
    >
      <PanelLeft />
      <span className="truncate">{label}</span>
      <span className="pointer-events-none absolute right-2 opacity-0 transition-opacity group-hover/nav:opacity-100 group-focus-visible/nav:opacity-100 group-data-[collapsible=icon]:hidden">
        <ShortcutKeys shortcut="Ctrl+B" />
      </span>
    </SidebarMenuButton>
  );
}
