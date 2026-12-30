import { useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { TaskItem } from "@/lib/types";
import { cn } from "@/lib/utils";

/** With fewer tasks than this, looking is quicker than typing. */
const SEARCH_FROM = 7;

/** The line under the timer: shows the linked task and changes it. With nothing to pick from, it opens Tasks. */
export function TaskPicker({
  tasks,
  activeTaskId,
  activeTaskTitle,
  onSelect,
  onOpenTasks,
}: {
  tasks: TaskItem[];
  activeTaskId: string | null;
  activeTaskTitle: string | null;
  onSelect: (id: string | null) => Promise<void>;
  onOpenTasks: () => void;
}) {
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const searchable = tasks.length >= SEARCH_FROM;
  const hasChoices = tasks.length > 0 || activeTaskId !== null;

  const pick = async (id: string | null) => {
    setOpen(false);
    await onSelect(id);
  };

  return (
    <Popover open={open} onOpenChange={(next) => (next && !hasChoices ? onOpenTasks() : setOpen(next))}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={activeTaskTitle ? `Linked task: ${activeTaskTitle}` : "Link a task"}
          className={cn(
            "-ml-2 flex h-7 min-w-0 items-center gap-1 rounded-md px-2 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent",
            activeTaskTitle && "text-foreground",
          )}
        >
          <span className="truncate">{activeTaskTitle ?? "No task linked"}</span>
          <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[300px] p-0"
        onOpenAutoFocus={(e) => {
          if (searchable) return;
          // Without a search box the list itself takes the arrow keys
          e.preventDefault();
          listRef.current?.focus();
        }}
      >
        <Command
          ref={listRef}
          label="Tasks"
          defaultValue={activeTaskId ?? undefined}
          filter={(_id, search, title) => (title?.join(" ").toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0)}
          className="outline-none"
          onKeyDown={(e) => {
            // Space would otherwise reach the timer's shortcut
            if (e.key === " " && !searchable) e.preventDefault();
          }}
        >
          {searchable && <CommandInput placeholder="Search tasks…" />}
          <CommandList className="max-h-60">
            <CommandEmpty>No matching tasks.</CommandEmpty>
            {tasks.length > 0 && (
              <CommandGroup>
                {tasks.map((t) => (
                  <CommandItem key={t.id} value={t.id} keywords={[t.title]} onSelect={() => void pick(t.id)}>
                    <Check className={cn("text-foreground", t.id !== activeTaskId && "invisible")} />
                    <span className="truncate" title={t.title}>
                      {t.title}
                    </span>
                    {t.status === "backlog" && <span className="ml-auto shrink-0 text-xs text-muted-foreground">Backlog</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {tasks.length > 0 && <CommandSeparator className="mx-0" />}
            <CommandGroup>
              <CommandItem value="__none__" keywords={["No task"]} onSelect={() => void pick(null)}>
                <Check className={cn("text-foreground", activeTaskId !== null && "invisible")} />
                No task
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
