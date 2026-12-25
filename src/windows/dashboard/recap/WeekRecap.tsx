import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, RotateCcw, X } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { Dialog } from "radix-ui";
import { toast } from "sonner";
import { Hint } from "@/components/locus/hint";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { shiftDateStr, todayDateStr } from "@/lib/format";
import type { WeeklyAnalytics } from "@/lib/types";
import { H, W } from "./landscape";
import { buildStory, drawStory } from "./story";

const BLINK_EVERY_MS = 3400;
const BLINK_MS = 180;
/** The saved picture is drawn at twice the landscape's size. */
const PICTURE_SCALE = 2;

const fontFamily = () => getComputedStyle(document.body).fontFamily;

interface WeekRecapProps {
  week: WeeklyAnalytics;
  /** Where on screen it opens from. */
  origin: { x: number; y: number };
  onClose: () => void;
}

/** Plays the week over the whole window. Mounted only while open. */
export function WeekRecap({ week: latest, origin, onClose }: WeekRecapProps) {
  // A session ending meanwhile shouldn't change the story halfway through
  const [week] = useState(latest);
  const [before, setBefore] = useState<WeeklyAnalytics | null>(null);
  const story = useMemo(() => buildStory(week, before, todayDateStr()), [week, before]);
  const storyRef = useRef(story);
  storyRef.current = story;
  const reduced = useReducedMotion() ?? false;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const startedAt = useRef<number | null>(null);
  const [ended, setEnded] = useState(reduced);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getWeeklyView(shiftDateStr(week.weekStart, -7))
      .then((res) => active && setBefore(res))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [week]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const font = fontFamily();
    let frame = 0;
    let drawn = "";
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const current = storyRef.current;
      startedAt.current ??= reduced ? now - current.end : now;
      const elapsed = now - startedAt.current;
      const t = Math.min(elapsed, current.end);
      if (elapsed >= current.end) setEnded(true);
      const phase = elapsed % BLINK_EVERY_MS;
      const blink = !reduced && phase < BLINK_MS ? Math.sin((phase / BLINK_MS) * Math.PI) : 0;

      const ratio = window.devicePixelRatio;
      const width = Math.round(canvas.clientWidth * ratio);
      const height = Math.round(canvas.clientHeight * ratio);
      // Once it's over, only a blink or a new size needs another frame
      const key = `${t} ${blink} ${width} ${height}`;
      if (key === drawn && current === story) return;
      drawn = key;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const scale = Math.max(width / W, height / H);
      ctx.setTransform(scale, 0, 0, scale, (width - W * scale) / 2, (height - H * scale) / 2);
      drawStory(ctx, current, t, { font, blink });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [reduced, story]);

  const skip = useCallback(() => {
    startedAt.current = performance.now() - storyRef.current.end;
  }, []);
  const replay = () => {
    startedAt.current = performance.now();
    setEnded(false);
  };

  const save = async () => {
    setSaving(true);
    try {
      const picture = document.createElement("canvas");
      picture.width = W * PICTURE_SCALE;
      picture.height = H * PICTURE_SCALE;
      const ctx = picture.getContext("2d");
      if (!ctx) throw new Error("The picture could not be drawn");
      ctx.scale(PICTURE_SCALE, PICTURE_SCALE);
      drawStory(ctx, story, story.end, { font: fontFamily() });
      const path = await api.saveWeekPicture(week.weekStart, picture.toDataURL("image/png").split(",")[1]);
      // Top left is empty sky
      toast.success("Picture saved", { description: path, position: "top-left" });
    } catch (err) {
      toast.error("Couldn't save the picture", {
        description: err instanceof Error ? err.message : String(err),
        position: "top-left",
      });
    } finally {
      setSaving(false);
    }
  };

  const open = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el || reduced) return;
      const at = `at ${origin.x}px ${origin.y}px`;
      el.animate([{ clipPath: `circle(0px ${at})` }, { clipPath: `circle(150vmax ${at})` }], {
        duration: 700,
        easing: "cubic-bezier(0.5, 0, 0.3, 1)",
      });
    },
    [origin, reduced],
  );

  return (
    <Dialog.Root open onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          ref={open}
          aria-describedby={undefined}
          onInteractOutside={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            // The dashboard's own shortcuts wait until this is closed
            if (e.key !== "Escape") e.nativeEvent.stopPropagation();
            if (e.key === " " && !ended && !(e.target instanceof HTMLButtonElement)) {
              e.preventDefault();
              skip();
            }
          }}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          className="fixed inset-0 z-50 bg-background outline-none"
        >
          <Dialog.Title className="sr-only">Your week</Dialog.Title>
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={story.beats.map((b) => `${b.title}, ${b.detail}`).join(". ")}
            onClick={skip}
            className="block size-full"
          />
          <div className="absolute top-4 right-4 flex items-center gap-2">
            {ended && (
              <div className="animate-enter flex items-center gap-2">
                {!reduced && (
                  <Button variant="secondary" size="sm" onClick={replay}>
                    <RotateCcw />
                    Play again
                  </Button>
                )}
                <Button variant="secondary" size="sm" disabled={saving} onClick={() => void save()}>
                  <Download />
                  Save picture
                </Button>
              </div>
            )}
            <Hint label="Close" shortcut="Esc" side="bottom" align="end">
              <Button variant="secondary" size="icon-sm" aria-label="Close" onClick={onClose}>
                <X />
              </Button>
            </Hint>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
