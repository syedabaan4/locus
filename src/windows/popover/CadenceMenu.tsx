import { useState } from "react";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { LocusMark } from "@/components/locus/LocusMark";
import { Button } from "@/components/ui/button";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { api } from "@/lib/api";
import type { Preset, TimerSnapshot } from "@/lib/types";
import { cn } from "@/lib/utils";

interface CadenceMenuProps {
  presets: Preset[];
  snapshot: TimerSnapshot | null;
  onPresetsChanged: (p: Preset[]) => void;
  onSnapshot: (s: TimerSnapshot) => void;
}

function presetDetail(p: Preset) {
  if (p.mode === "free") return "Count up, break when you like";
  const r = Math.max(2, p.roundsBeforeLong);
  return `${Math.round(p.focusSec / 60)}m focus · ${Math.round(p.shortBreakSec / 60)}m break · ${r} rounds`;
}

export function CadenceMenu({ presets, snapshot, onPresetsChanged, onSnapshot }: CadenceMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [focusMin, setFocusMin] = useState("40");
  const [breakMin, setBreakMin] = useState("8");
  const [roundsInput, setRoundsInput] = useState("4");
  const [error, setError] = useState<{ field: "focus" | "break" | "rounds"; message: string } | null>(null);

  const phase = snapshot?.phase ?? "idle";
  const isBreak = phase === "runningBreak" || (phase === "paused" && snapshot?.kind !== "focus");
  const isFree = snapshot?.mode === "free";
  const rounds = Math.max(2, snapshot?.roundsBeforeLong ?? 4);

  const label = isBreak
    ? snapshot?.kind === "long_break"
      ? "Long break"
      : "Short break"
    : isFree
      ? "Free focus"
      : phase === "idle"
        ? (snapshot?.presetName ?? "Focus")
        : `Round ${snapshot?.roundIndex ?? 1} of ${rounds}`;

  const select = async (id: string) => {
    onSnapshot(await api.selectPreset(id));
  };

  const saveCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const f = Number(focusMin);
    const b = Number(breakMin);
    const r = Number(roundsInput);
    if (!Number.isFinite(f) || f < 5 || f > 180) {
      setError({ field: "focus", message: "Focus must be between 5 and 180 minutes." });
      return;
    }
    if (!Number.isFinite(b) || b < 1 || b > 60) {
      setError({ field: "break", message: "Break must be between 1 and 60 minutes." });
      return;
    }
    if (!Number.isFinite(r) || r < 2 || r > 12) {
      setError({ field: "rounds", message: "Rounds must be between 2 and 12." });
      return;
    }
    setError(null);
    const fm = Math.round(f);
    const bm = Math.round(b);
    const rm = Math.round(r);
    const saved = await api.savePreset({
      id: "",
      name: `${fm} / ${bm}`,
      mode: "pomodoro",
      focusSec: fm * 60,
      shortBreakSec: bm * 60,
      longBreakSec: Math.min(45, bm * 2) * 60,
      roundsBeforeLong: rm,
      allowOvertime: true,
      isDefault: false,
      sortOrder: presets.length,
    });
    onPresetsChanged(await api.listPresets());
    onSnapshot(await api.selectPreset(saved.id));
    setCustomOpen(false);
  };

  return (
    <Popover open={customOpen} onOpenChange={setCustomOpen}>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="-ml-2 h-8 gap-1.5 px-2 font-medium">
              <span>{label}</span>
              <ChevronDown className={cn("size-3.5 text-muted-foreground transition-transform duration-200", menuOpen && "rotate-180")} />
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent
          align="start"
          className="w-64"
          onCloseAutoFocus={(e) => {
            if (customOpen) e.preventDefault();
          }}
        >
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Cadence</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={snapshot?.presetId ?? ""} onValueChange={(v) => void select(v)}>
            {presets.map((p) => (
              <DropdownMenuRadioItem key={p.id} value={p.id} className="py-2">
                <div className="flex flex-col gap-0.5">
                  <span className="font-medium">{p.mode === "free" ? "Free focus" : p.name}</span>
                  <span className="text-xs text-muted-foreground">{presetDetail(p)}</span>
                </div>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              setError(null);
              setCustomOpen(true);
            }}
          >
            <SlidersHorizontal />
            Custom cadence…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <PopoverContent align="start" className="w-64 p-4">
        <form onSubmit={saveCustom} noValidate className="space-y-4">
          <div className="flex items-center gap-2">
            <LocusMark className="size-4 text-muted-foreground" />
            <p className="text-sm font-medium">Custom cadence</p>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1.5">
              <Label htmlFor="cad-focus" className="text-xs">
                Focus (m)
              </Label>
              <Input
                id="cad-focus"
                type="number"
                inputMode="numeric"
                min={5}
                max={180}
                autoFocus
                value={focusMin}
                aria-invalid={error?.field === "focus" || undefined}
                onChange={(e) => {
                  setFocusMin(e.target.value);
                  if (error?.field === "focus") setError(null);
                }}
                className="tabular"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cad-break" className="text-xs">
                Break (m)
              </Label>
              <Input
                id="cad-break"
                type="number"
                inputMode="numeric"
                min={1}
                max={60}
                value={breakMin}
                aria-invalid={error?.field === "break" || undefined}
                onChange={(e) => {
                  setBreakMin(e.target.value);
                  if (error?.field === "break") setError(null);
                }}
                className="tabular"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cad-rounds" className="text-xs">
                Rounds
              </Label>
              <Input
                id="cad-rounds"
                type="number"
                inputMode="numeric"
                min={2}
                max={12}
                value={roundsInput}
                aria-invalid={error?.field === "rounds" || undefined}
                onChange={(e) => {
                  setRoundsInput(e.target.value);
                  if (error?.field === "rounds") setError(null);
                }}
                className="tabular"
              />
            </div>
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error.message}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setCustomOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm">
              Use cadence
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
