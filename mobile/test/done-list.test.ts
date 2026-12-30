/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { groupDoneByDay } from "@/format";
import type { TaskItem } from "@/types";

const done = (id: string, at: Date | null) =>
  ({ id, completedAtUtc: at && Math.floor(at.getTime() / 1000) }) as unknown as TaskItem;

test("finished tasks are grouped by the day they were finished, latest first", () => {
  // Wednesday 30 December 2026
  const day = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);
  const groups = groupDoneByDay(
    [
      done("unknown", null),
      done("last-week", day(23, 23, 59)),
      done("late-yesterday", day(29, 23, 59)),
      done("morning", day(30, 0, 1)),
      done("thursday", day(24, 0, 1)),
      done("evening", day(30, 20)),
    ],
    "2026-12-30",
  );
  const thursday = day(24, 12).toLocaleDateString([], { weekday: "long" });
  assert.deepEqual(
    groups.map((g) => [g.label, g.tasks.map((t) => t.id)]),
    [
      ["Today", ["evening", "morning"]],
      ["Yesterday", ["late-yesterday"]],
      [thursday, ["thursday"]],
      ["Earlier", ["last-week", "unknown"]],
    ],
  );
});
