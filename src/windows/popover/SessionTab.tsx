import { useEffect, useState } from "react";
import { Check, ChevronsUpDown, Eye, EyeOff, Link2, Play, RotateCcw } from "lucide-react";
import {
  AppIcon,
  CLASSIFICATION_DOT,
  CLASSIFICATION_LABEL,
  CLASSIFICATIONS,
  type Classification,
} from "@/components/locus/classification";
import { Hint } from "@/components/locus/hint";
import { SplitBar } from "@/components/locus/split-bar";
import { StateEmpty } from "@/components/locus/state-empty";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import type { AppSettings, TaskItem, TodayActivitySummary, TodayAppBreakdown } from "@/lib/types";
import { cn } from "@/lib/utils";

interface SessionTabProps {
  activity: TodayActivitySummary | null;
  sessionActivity: TodayActivitySummary | null;
  settings: AppSettings | null;
  tasks: TaskItem[];
  activeTaskId: string | null;
  todayFocusSec: number;
  isIdle: boolean;
  isBreak: boolean;
  onStartFocus: () => void;
  onRefreshActivity: () => void;
  onSelectTask: (taskId: string | null) => Promise<void>;
  onToggleTracking: () => void;
}

export function SessionTab({
  activity,
  sessionActivity,
  settings,
  tasks,
  activeTaskId,
  todayFocusSec,
  isIdle,
  isBreak,
  onStartFocus,
  onRefreshActivity,
  onSelectTask,
  onToggleTracking,
}: SessionTabProps) {
  const isFocusSession = !isIdle && !isBreak;
  const [viewScope, setViewScope] = useState<"session" | "today">(isFocusSession ? "session" : "today");

  useEffect(() => {
    setViewScope(isFocusSession ? "session" : "today");
  }, [isFocusSession]);

  const showingSession = isFocusSession && viewScope === "session";
  const shownActivity = showingSession ? sessionActivity : activity;
  const trackingOn = settings?.appTrackingEnabled ?? true;
  const total = shownActivity?.totalTrackedSec ?? 0;
  const apps = shownActivity?.apps ?? [];

  const reclassify = async (
    app: TodayAppBreakdown,
    cls: Classification,
    scope: "session" | "always" | "reset",
  ) => {
    await api.reclassifyApp(app.appExe, app.appName, cls, scope);
    onRefreshActivity();
  };

  return (
    <div className="flex min-h-full flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xl font-semibold tracking-tight tabular">
            {total > 0 ? (
              <>
                {Math.round(shownActivity?.focusedPct ?? 0)}%
                <span className="ml-1.5 text-base font-normal text-muted-foreground">focused</span>
              </>
            ) : !showingSession && todayFocusSec > 0 ? (
              <>
                {formatDuration(todayFocusSec)}
                <span className="ml-1.5 text-base font-normal text-muted-foreground">focused</span>
              </>
            ) : null}
          </div>
          {total > 0 && (
            <p className="text-xs text-muted-foreground tabular">
              {formatDuration(total)} of app activity {showingSession ? "this session" : "today"}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {isFocusSession && (
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              className="h-7"
              value={viewScope}
              onValueChange={(v) => {
                if (v === "session" || v === "today") setViewScope(v);
              }}
              aria-label="Activity scope"
            >
              <ToggleGroupItem value="session" className="px-2 text-xs">Session</ToggleGroupItem>
              <ToggleGroupItem value="today" className="px-2 text-xs">Today</ToggleGroupItem>
            </ToggleGroup>
          )}
          <Hint label={trackingOn ? "Pause app tracking" : "Resume app tracking"} side="left">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={trackingOn ? "Pause app tracking" : "Resume app tracking"}
              aria-pressed={!trackingOn}
              onClick={onToggleTracking}
              className="text-muted-foreground"
            >
              {trackingOn ? <Eye /> : <EyeOff />}
            </Button>
          </Hint>
        </div>
      </div>

      {apps.length === 0 ? (
        !trackingOn ? (
          <StateEmpty
            compact
            title="App tracking is paused"
            description="Timers and tasks still record."
          >
            <Button size="sm" variant="secondary" onClick={onToggleTracking}>
              Resume tracking
            </Button>
          </StateEmpty>
        ) : isIdle ? (
          <StateEmpty
            compact
            title="No activity yet"
          >
            <Button size="sm" onClick={onStartFocus}>
              <Play className="fill-current" />
              Start focus
            </Button>
          </StateEmpty>
        ) : (
          <StateEmpty
            compact
            title="No apps recorded yet"
            description="Apps you use during this session will show up here."
          />
        )
      ) : (
        <>
          <SplitBar summary={shownActivity!} />
          <ul className="-mx-2" aria-label={showingSession ? "Apps used this session" : "Apps used today"}>
            {apps.slice(0, 6).map((app) => (
              <ContextMenu key={`${app.appExe}:${app.appName}:${app.classification}`}>
                <ContextMenuTrigger asChild>
                  <li className="group flex items-center gap-3 rounded-lg px-2 py-2 text-sm transition-colors hover:bg-accent/50 data-[state=open]:bg-accent/50">
                    <span className={cn("size-1.5 shrink-0 rounded-full", CLASSIFICATION_DOT[app.classification])} aria-hidden="true" />
                    <AppIcon name={app.appName} src={app.iconDataUri} />
                    <span className="min-w-0 flex-1 truncate" title={app.appName}>
                      {app.appName}
                    </span>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`Change category for ${app.appName}, currently ${CLASSIFICATION_LABEL[app.classification]}`}
                          className={cn(
                            "touch-reveal cursor-pointer rounded-md px-1.5 py-0.5 text-xs text-muted-foreground outline-none transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:opacity-100",
                            app.sessionOverride ? "opacity-90" : "opacity-0 group-hover:opacity-100",
                          )}
                        >
                          {CLASSIFICATION_LABEL[app.classification]}
                          {app.sessionOverride && " · session"}
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" collisionPadding={16} className="w-48">
                        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                          {isFocusSession ? "For this session" : "Default for future sessions"}
                        </DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuRadioGroup
                          value={app.classification}
                          onValueChange={(v) =>
                            void reclassify(app, v as Classification, isFocusSession ? "session" : "always")
                          }
                        >
                          {CLASSIFICATIONS.map((c) => (
                            <DropdownMenuRadioItem key={c} value={c}>
                              <span className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />
                              {CLASSIFICATION_LABEL[c]}
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                        {isFocusSession && (
                          <>
                            {app.sessionOverride && (
                              <DropdownMenuItem
                                onSelect={() => void reclassify(app, app.classification, "reset")}
                              >
                                <RotateCcw className="size-3.5" />
                                Reset to default
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                              Always (default rule)
                            </DropdownMenuLabel>
                            <DropdownMenuRadioGroup
                              value={app.defaultClassification ?? app.classification}
                              onValueChange={(v) => void reclassify(app, v as Classification, "always")}
                            >
                              {CLASSIFICATIONS.map((c) => (
                                <DropdownMenuRadioItem key={c} value={c}>
                                  <span className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />
                                  {CLASSIFICATION_LABEL[c]}
                                </DropdownMenuRadioItem>
                              ))}
                            </DropdownMenuRadioGroup>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <span className="w-14 text-right text-muted-foreground tabular">{formatDuration(app.durationSec)}</span>
                  </li>
                </ContextMenuTrigger>
                <ContextMenuContent collisionPadding={16} className="w-48">
                  <ContextMenuLabel className="text-xs font-normal text-muted-foreground">
                    {app.appName} {isFocusSession ? "· this session" : "· default"}
                  </ContextMenuLabel>
                  <ContextMenuSeparator />
                  <ContextMenuRadioGroup
                    value={app.classification}
                    onValueChange={(v) =>
                      void reclassify(app, v as Classification, isFocusSession ? "session" : "always")
                    }
                  >
                    {CLASSIFICATIONS.map((c) => (
                      <ContextMenuRadioItem key={c} value={c}>
                        <span className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />
                        {CLASSIFICATION_LABEL[c]}
                      </ContextMenuRadioItem>
                    ))}
                  </ContextMenuRadioGroup>
                  {isFocusSession && (
                    <>
                      {app.sessionOverride && (
                        <ContextMenuItem
                          onSelect={() => void reclassify(app, app.classification, "reset")}
                        >
                          <RotateCcw className="size-3.5" />
                          Reset to default
                        </ContextMenuItem>
                      )}
                      <ContextMenuSeparator />
                      <ContextMenuLabel className="text-xs font-normal text-muted-foreground">
                        Always (default rule)
                      </ContextMenuLabel>
                      <ContextMenuRadioGroup
                        value={app.defaultClassification ?? app.classification}
                        onValueChange={(v) => void reclassify(app, v as Classification, "always")}
                      >
                        {CLASSIFICATIONS.map((c) => (
                          <ContextMenuRadioItem key={c} value={c}>
                            <span className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />
                            {CLASSIFICATION_LABEL[c]}
                          </ContextMenuRadioItem>
                        ))}
                      </ContextMenuRadioGroup>
                    </>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            ))}
          </ul>
        </>
      )}

      <div className="mt-auto">
        <TaskLinker tasks={tasks} activeTaskId={activeTaskId} onSelect={onSelectTask} />
      </div>
    </div>
  );
}

function TaskLinker({
  tasks,
  activeTaskId,
  onSelect,
}: {
  tasks: TaskItem[];
  activeTaskId: string | null;
  onSelect: (id: string | null) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const active = tasks.find((t) => t.id === activeTaskId);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="w-full justify-between bg-transparent font-normal" aria-label="Link a task to this session">
          <span className="flex min-w-0 items-center gap-2">
            <Link2 className="text-muted-foreground" />
            <span className={cn("truncate", !active && "text-muted-foreground")}>{active ? active.title : "Link a task to this session"}</span>
          </span>
          <ChevronsUpDown className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" className="w-(--radix-popover-trigger-width) p-0">
        <Command>
          <CommandInput placeholder="Search tasks…" />
          <CommandList className="max-h-52">
            <CommandEmpty>No matching tasks.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__none__ no task unassigned"
                onSelect={async () => {
                  await onSelect(null);
                  setOpen(false);
                }}
              >
                <span className="text-muted-foreground">No task</span>
                {activeTaskId === null && <Check className="ml-auto" />}
              </CommandItem>
              {tasks.map((t) => (
                <CommandItem
                  key={t.id}
                  value={`${t.title} ${t.id}`}
                  onSelect={async () => {
                    await onSelect(t.id);
                    setOpen(false);
                  }}
                >
                  <span className="truncate">{t.title}</span>
                  {t.status === "backlog" && <span className="ml-auto text-xs text-muted-foreground">Backlog</span>}
                  {t.id === activeTaskId && <Check className={cn(t.status !== "backlog" && "ml-auto")} />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
