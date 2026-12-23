import { useState } from "react";
import { View } from "react-native";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import { minuteOfDay } from "@/db/insights";
import { formatDuration } from "@/format";
import { cn } from "@/lib/utils";
import type { SessionSummaryRow } from "@/types";
import { ChartDetail, Legend, stepIndex, TouchChart } from "./chart";
import { describeSession, sessionMeta } from "./session-text";

const TRACK_H = 56;
const LABEL_W = 40;
/** Blocks and gaps narrower than a fingertip are picked as if they were this wide. */
const MIN_TARGET = 44;

interface Block {
  session: SessionSummaryRow;
  start: number;
  end: number;
}

/** The day's sessions laid out by the clock. Sessions come oldest first. */
export function TimelineCard({
  date,
  sessions,
  distractionStarts,
}: {
  date: string;
  sessions: SessionSummaryRow[];
  distractionStarts: Map<string, number[]>;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const blocks: Block[] = sessions.map((session) => ({
    session,
    start: minuteOfDay(session.startedAtUtc, date),
    end: minuteOfDay(session.endedAtUtc, date),
  }));
  const switches = sessions.flatMap((s) => (distractionStarts.get(s.id) ?? []).map((t) => minuteOfDay(t, date)));
  const { from, span } = hourSpan(blocks);
  const focusCount = sessions.filter((s) => s.kind === "focus").length;
  const summary = [
    count(focusCount, "focus session"),
    count(sessions.length - focusCount, "break"),
    count(switches.length, "distracting switch", "distracting switches"),
  ].join(" · ");

  const selectedIndex = blocks.findIndex((b) => b.session.id === selectedId);
  const selected = blocks[selectedIndex]?.session;
  const selectedDuration = selected ? formatDuration(selected.activeSec + selected.overtimeSec) : "";

  /** Left edge and width on screen; even a one-minute break stays visible. */
  const place = (b: Block, width: number) => {
    const w = Math.max(3, ((b.end - b.start) / span) * width);
    return { left: Math.min(width - w, ((b.start - from) / span) * width), width: w };
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Timeline</CardTitle>
        <CardDescription className="tabular-nums">{summary}</CardDescription>
      </CardHeader>
      <CardContent className="gap-3">
        <View>
          <TouchChart
            height={TRACK_H}
            label={`Timeline. ${summary}`}
            selectedText={selected ? `${describeSession(selected)}, ${selectedDuration} · ${sessionMeta(selected)}` : undefined}
            onStep={(delta) => setSelectedId(blocks[stepIndex(selectedIndex, delta, blocks.length)]?.session.id ?? null)}
            onPick={(x, _y, width) => setSelectedId(nearestBlock(blocks, x, (b) => place(b, width))?.session.id ?? null)}
          >
            {(width) => (
              <>
                <View className="absolute inset-0 rounded-lg border border-border bg-foreground/[0.03]" />
                {hourMarks(from, span, width)
                  .filter((m) => m.x > 0 && m.x < width)
                  .map((m) => (
                    <View key={m.minute} className="absolute inset-y-0 w-px bg-border" style={{ left: m.x }} />
                  ))}
                {blocks.map((b) => {
                  const s = b.session;
                  const box = place(b, width);
                  const overtime = s.outcome !== "abandoned" ? s.overtimeSec / Math.max(1, s.activeSec + s.overtimeSec) : 0;
                  return (
                    <View key={s.id} className={cn("absolute inset-y-2.5 overflow-hidden rounded-[4px]", blockStyle(s))} style={box}>
                      {s.kind === "focus" && overtime > 0 && (
                        <View className="absolute inset-y-0 right-0 bg-overtime" style={{ width: Math.max(2, overtime * box.width) }} />
                      )}
                    </View>
                  );
                })}
                {switches.map((minute, i) => (
                  <View
                    key={i}
                    className="absolute inset-y-1.5 w-1 items-center bg-card"
                    style={{ left: ((minute - from) / span) * width - 2 }}
                  >
                    <View className="h-full w-0.5 bg-distract" />
                  </View>
                ))}
                {selected && <SelectionRing {...place(blocks[selectedIndex], width)} />}
              </>
            )}
          </TouchChart>
          <HourLabels from={from} span={span} />
        </View>
        <View className="flex-row flex-wrap gap-x-4 gap-y-1">
          <Legend swatch="bg-focus" label="Focus" />
          <Legend swatch="bg-overtime" label="Overtime" />
          <Legend swatch="border border-dashed border-break bg-break/15" label="Break" />
          <Legend swatch="w-0.5 bg-distract" label="Switch" />
        </View>
        {selected && <ChartDetail title={describeSession(selected)} value={selectedDuration} detail={sessionMeta(selected)} />}
      </CardContent>
    </Card>
  );
}

function SelectionRing({ left, width }: { left: number; width: number }) {
  return (
    <View className="absolute inset-y-1.5 rounded-md border-[1.5px] border-foreground" style={{ left: left - 4, width: width + 8 }} />
  );
}

function HourLabels({ from, span }: { from: number; span: number }) {
  const [width, setWidth] = useState(0);
  return (
    <View
      className="mt-1.5 h-4"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {width > 0 &&
        hourMarks(from, span, width).map(({ minute, x }) => {
          const left = Math.min(width - LABEL_W, Math.max(0, x - LABEL_W / 2));
          const align = x < LABEL_W / 2 ? "text-left" : x > width - LABEL_W / 2 ? "text-right" : "text-center";
          return (
            <Text
              key={minute}
              className={cn("absolute text-[11px] text-muted-foreground tabular-nums", align)}
              style={{ left, width: LABEL_W }}
              allowFontScaling={false}
            >
              {`${String(minute / 60).padStart(2, "0")}:00`}
            </Text>
          );
        })}
    </View>
  );
}

function blockStyle(s: SessionSummaryRow) {
  if (s.kind !== "focus") return "border border-dashed border-break bg-break/15";
  return s.outcome === "abandoned" ? "border border-muted-foreground/40 bg-muted-foreground/25" : "bg-focus";
}

function count(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Whole hours around the sessions, at least two of them. */
function hourSpan(blocks: Block[]): { from: number; span: number } {
  const first = Math.floor(Math.min(...blocks.map((b) => b.start)) / 60) * 60;
  const last = Math.ceil(Math.max(...blocks.map((b) => b.end)) / 60) * 60;
  const to = Math.min(1440, Math.max(last, first + 120));
  const from = Math.min(first, to - 120);
  return { from, span: to - from };
}

/** Hours to mark, spaced so that their labels don't touch. */
function hourMarks(from: number, span: number, width: number): { minute: number; x: number }[] {
  const hours = span / 60;
  const every = [1, 2, 3, 4, 6].find((n) => (width / hours) * n >= LABEL_W + 8) ?? 6;
  const marks: { minute: number; x: number }[] = [];
  for (let h = 0; h <= hours; h += every) marks.push({ minute: from + h * 60, x: (h / hours) * width });
  return marks;
}

/**
 * The block meant by a touch at `x`. Distance counts relative to the block's size, so a short
 * break beside a long session can still be hit.
 */
function nearestBlock(blocks: Block[], x: number, place: (b: Block) => { left: number; width: number }): Block | null {
  let best: { block: Block; distance: number } | null = null;
  for (const block of blocks) {
    const { left, width } = place(block);
    const distance = Math.abs(x - (left + width / 2)) / (Math.max(width, MIN_TARGET) / 2);
    if (distance <= 1 && (best == null || distance < best.distance)) best = { block, distance };
  }
  return best?.block ?? null;
}
