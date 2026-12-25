/**
 * The week told as a sunrise. Everything on screen is a function of the time since the start, so
 * the player, skipping ahead and the saved picture all draw from the same place.
 */
import { formatDuration, formatHumanWeekRange } from "@/lib/format";
import type { WeeklyAnalytics } from "@/lib/types";
import { DAWN, H, NIGHT, SUN, W, drawFarRidge, drawNearRidges, drawStars, mix, mixSky, skyAt, toCss, type Lab } from "./landscape";
import { drawLoco, type LocoPose } from "./loco";

interface Beat {
  start: number;
  title: string;
  detail: string;
  /** Seconds of focus the title counts up to. */
  countTo?: number;
  /** Only the detail changes; the title is already there. */
  sameTitle?: boolean;
}

/** A day with focus is a ring in the sky, and the more focus, the thicker the ring. */
interface Ring {
  start: number;
  thickness: number;
  name: string;
  time: string;
}

export interface Story {
  beats: Beat[];
  rings: Ring[];
  hops: number[];
  naps: { start: number; end: number }[];
  best: { index: number; start: number; end: number } | null;
  /** When the last day is in, and the sun is up. */
  dawn: number;
  /** Nothing but Loco's blinking moves after this. */
  end: number;
}

const INTRO_MS = 2200;
const DAY_MS = 1150;
const OFF_MS = 850;
const BEST_MS = 2100;
const COUNT_MS = 1300;
const HOP_MS = 520;
const SUN_RADIUS = 122;
/** From the sun to just below the top edge. */
const RINGS_HEIGHT = 306;
const RING_MIN = 27;
const RING_MAX = 96;

export function buildStory(week: WeeklyAnalytics, before: WeeklyAnalytics | null, today: string): Story {
  const focusOf = (d: WeeklyAnalytics["days"][number]) => d.deepSec + d.fragmentedSec;
  // Today only counts once it has something to show
  const days = week.days.filter((d) => d.date < today || focusOf(d) > 0);
  const active = days.filter((d) => focusOf(d) > 0);
  const most = active.reduce((a, b) => (focusOf(b) > focusOf(a) ? b : a), active[0]);
  const total = active.reduce((sum, d) => sum + focusOf(d), 0);
  // A full week fills the sky; one or two days shouldn't
  const perSec = Math.min((RINGS_HEIGHT - RING_MIN * active.length) / total, (RING_MAX - RING_MIN) / focusOf(most));

  const range = formatHumanWeekRange(week.weekStart, week.weekEnd);
  const beats: Beat[] = [{ start: 250, title: "Your week", detail: range }];
  const rings: Ring[] = [];
  const hops: number[] = [];
  const naps: Story["naps"] = [];
  let t = INTRO_MS;
  for (const d of days) {
    const [y, m, dd] = d.date.split("-").map(Number);
    const name = new Date(y, m - 1, dd).toLocaleDateString("en", { weekday: "long" });
    const sec = focusOf(d);
    beats.push({ start: t, title: name, detail: sec > 0 ? formatDuration(sec) : "Day off" });
    if (sec > 0) {
      rings.push({
        start: t + 120,
        thickness: RING_MIN + perSec * sec,
        name,
        time: formatDuration(sec),
      });
      hops.push(t);
      t += DAY_MS;
    } else {
      naps.push({ start: t, end: t + OFF_MS });
      t += OFF_MS;
    }
  }
  const dawn = t;

  let best: Story["best"] = null;
  if (active.length > 1) {
    const index = active.indexOf(most);
    best = { index, start: t, end: t + BEST_MS };
    beats.push({ start: t, title: `${rings[index].name} was your best day`, detail: formatDuration(focusOf(most)) });
    t += BEST_MS;
  }

  // Only good news: a smaller week or a scattered one just isn't mentioned
  const more = before && before.totalFocusSec > 0 ? total - before.totalFocusSec : 0;
  const deep = week.totalDeepSec >= total / 2 ? `${formatDuration(week.totalDeepSec)} of it deep` : "";
  const title = `${formatDuration(total)} of focus`;
  const news = more >= 60 ? `${formatDuration(more)} more than the week before` : deep;
  beats.push({ start: t, title, detail: news, countTo: total });
  hops.push(t + COUNT_MS, t + COUNT_MS + HOP_MS);
  t += COUNT_MS + 2400;
  beats.push({ start: t, title, detail: deep ? `${range} · ${deep}` : range, sameTitle: true });
  return { beats, rings, hops, naps, best, dawn, end: t + 500 };
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const out = (v: number) => 1 - (1 - clamp(v)) ** 3;
const smooth = (v: number) => clamp(v) ** 2 * (3 - 2 * clamp(v));
const settle = (v: number) => 1 + 2.1 * (clamp(v) - 1) ** 3 + 1.1 * (clamp(v) - 1) ** 2;
/** Up at `start`, down again at `end`. */
const during = (t: number, start: number, end: number, fade: number) => smooth((t - start) / fade) * (1 - smooth((t - end) / fade));

function pose(story: Story, t: number, blink: number): { up: number; look: LocoPose } {
  const awake = smooth((t - 1100) / 260);
  let up = -150 * (1 - settle((t - 700) / 900));
  const look: LocoPose = { blink: Math.max(blink, 1 - awake), laugh: 0, sx: 1, sy: 1, pitch: 0, lookY: 0 };
  for (const start of story.hops) {
    const p = (t - start) / HOP_MS;
    if (p <= -0.2 || p >= 1.35) continue;
    if (p < 0 || p > 1) {
      // Crouch before, land after
      const k = p < 0 ? Math.sin(((p + 0.2) / 0.2) * Math.PI) : Math.sin(((p - 1) / 0.35) * Math.PI);
      look.sx = 1 + 0.07 * k;
      look.sy = 1 - 0.09 * k;
      up -= 5 * k;
    } else {
      const k = Math.sin(p * Math.PI);
      up += 40 * k;
      look.sx = 1 - 0.04 * k;
      look.sy = 1 + 0.05 * k;
      look.lookY = -3 * k;
      look.pitch = 0.12 * k;
    }
  }
  for (const nap of story.naps) {
    const k = during(t, nap.start, nap.end - 160, 200);
    look.blink = Math.max(look.blink ?? 0, k);
    up -= 12 * k;
  }
  const last = story.hops[story.hops.length - 1];
  look.laugh = during(t, last - HOP_MS - 80, last + 1500, 180);
  return { up, look };
}

function drawCaption(ctx: CanvasRenderingContext2D, story: Story, t: number, font: string) {
  story.beats.forEach((beat, i) => {
    const next = story.beats[i + 1];
    if (t < beat.start || (next && t >= next.start)) return;
    const arrived = out((t - beat.start) / 280);
    const leaving = next ? 1 - smooth((t - next.start + 130) / 130) : 1;
    const shown = arrived * leaving;
    const counted = beat.countTo ? beat.countTo * out((t - beat.start) / COUNT_MS) : 0;
    const title = beat.countTo ? `${formatDuration(Math.max(Math.min(60, beat.countTo), counted))} of focus` : beat.title;
    const y = 590 + (beat.sameTitle ? 0 : 14 * (1 - arrived));
    ctx.globalAlpha = (beat.sameTitle ? 1 : arrived) * (next?.sameTitle ? 1 : leaving);
    ctx.fillStyle = "white";
    ctx.font = `650 54px ${font}`;
    ctx.letterSpacing = "-1.6px";
    ctx.fillText(title, W / 2, y);
    ctx.globalAlpha = shown * 0.78;
    ctx.font = `450 23px ${font}`;
    ctx.letterSpacing = "0px";
    ctx.fillText(beat.detail, W / 2, y + 40);
  });
  ctx.globalAlpha = 1;
}

/** Draws the moment `t`, in the landscape's own 1200 × 675 units. */
export function drawStory(ctx: CanvasRenderingContext2D, story: Story, t: number, { font, blink = 0 }: { font: string; blink?: number }) {
  const first = story.rings[0]?.start ?? 0;
  const dawning = smooth((t - first) / Math.max(1, story.dawn - first));
  // Blue to orange passes through grey, so the colours get a push on the way
  const vivid = 1 + 0.9 * Math.sin(dawning * Math.PI);
  const sky = mixSky(NIGHT, DAWN, dawning).map(([l, a, b]): Lab => [l, a * vivid, b * vivid]);

  ctx.fillStyle = toCss(sky[9]);
  ctx.fillRect(-W, -H, W * 3, H * 3);
  drawStars(ctx, 1 - dawning);

  // Every new day starts at the sun and pushes the earlier ones outwards
  const grown = story.rings.map((r) => settle((t - r.start) / 620) * (t > r.start ? 1 : 0));
  const picked = story.best ? during(t, story.best.start, story.best.end - 250, 250) : 0;
  const bands: { ring: Ring; inner: number; outer: number; color: string; dark: boolean; shown: number }[] = [];
  let radius = SUN_RADIUS;
  let step = 1;
  for (let i = story.rings.length - 1; i >= 0; i--) {
    if (grown[i] <= 0) continue;
    const ring = story.rings[i];
    const outer = radius + ring.thickness * grown[i];
    const others = story.best?.index === i ? 0 : picked * 0.6;
    const color = mix(skyAt(sky, step), sky[8], others);
    bands.push({ ring, inner: radius, outer, color: toCss(color), dark: color[0] > 0.68, shown: smooth((grown[i] - 0.5) * 2) * (1 - others) });
    radius = outer;
    step += Math.min(1, grown[i]);
  }
  const circle = (r: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(SUN.x, SUN.y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  for (const band of [...bands].reverse()) circle(band.outer, band.color);
  circle(SUN_RADIUS * out((t - 500) / 900), toCss(sky[0]));

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  for (const { ring, inner, outer, dark, shown } of bands) {
    if (shown <= 0.01) continue;
    const y = SUN.y - (inner + outer) / 2 + 6;
    ctx.fillStyle = dark ? toCss(sky[9]) : "white";
    ctx.letterSpacing = "0px";
    ctx.font = `600 17px ${font}`;
    const day = ring.name.slice(0, 3);
    const gap = 7;
    const dayWidth = ctx.measureText(day).width;
    ctx.font = `450 17px ${font}`;
    const left = SUN.x - (dayWidth + gap + ctx.measureText(ring.time).width) / 2;
    ctx.textAlign = "left";
    ctx.globalAlpha = shown * 0.85;
    ctx.fillText(ring.time, left + dayWidth + gap, y);
    ctx.globalAlpha = shown;
    ctx.font = `600 17px ${font}`;
    ctx.fillText(day, left, y);
    ctx.textAlign = "center";
  }
  ctx.globalAlpha = 1;

  drawFarRidge(ctx, sky);
  const { up, look } = pose(story, t, blink);
  drawLoco(ctx, SUN.x, SUN.y - 36 - up, 184, look);
  drawNearRidges(ctx, sky, 1 - dawning);
  drawCaption(ctx, story, t, font);
}
