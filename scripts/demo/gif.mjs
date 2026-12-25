/**
 * A GIF encoder for the demo. Every frame gets its own palette of 255 colours, and only the pixels
 * whose source has changed whose source has changed are drawn again, so still parts neither flicker nor cost anything.
 * ffmpeg decodes and scales the frames; each worker encodes a run of them.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";

/** How far a channel may drift from what is on screen before the pixel is drawn again. */
const STILL = 2;
/** How far off a drawn pixel's colour may be before a later frame, with colours to spare, corrects it. */
const OFF = 2;
const CLEAR = 255;

function nearestIn(palette, r, g, b) {
  let best = 0;
  let least = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = p[0] - r;
    const dg = p[1] - g;
    const db = p[2] - b;
    const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    if (d < least) {
      least = d;
      best = i;
    }
  }
  return best;
}

/** Splits the frame's colours into up to 255 boxes, always the one with the most spread, and averages each. */
function buildPalette(src, changed, n) {
  // 5 bits a channel to sort by, exact sums to average
  const count = new Uint32Array(32768);
  const sums = new Float64Array(32768 * 3);
  for (let i = 0; i < n; i++) {
    if (!changed[i]) continue;
    const r = src[i * 3];
    const g = src[i * 3 + 1];
    const b = src[i * 3 + 2];
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    count[k]++;
    sums[k * 3] += r;
    sums[k * 3 + 1] += g;
    sums[k * 3 + 2] += b;
  }
  const cells = [];
  for (let k = 0; k < 32768; k++) {
    const c = count[k];
    // Weighted by the root of how common it is, so small text and icons keep their colours
    if (c) cells.push({ c, w: Math.sqrt(c), v: [sums[k * 3] / c, sums[k * 3 + 1] / c, sums[k * 3 + 2] / c] });
  }
  const measure = (list) => {
    let total = 0;
    const mean = [0, 0, 0];
    for (const { w, v } of list) {
      total += w;
      for (let a = 0; a < 3; a++) mean[a] += w * v[a];
    }
    const spread = [0, 0, 0];
    for (let a = 0; a < 3; a++) mean[a] /= total;
    for (const { w, v } of list) for (let a = 0; a < 3; a++) spread[a] += w * (v[a] - mean[a]) ** 2;
    spread[1] *= 1.6; // the eye sees green best
    const axis = spread.indexOf(Math.max(...spread));
    return { list, axis, mean, score: list.length > 1 ? spread[axis] : 0 };
  };
  const boxes = cells.length ? [measure(cells)] : [];
  while (boxes.length < CLEAR) {
    let at = -1;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].score > 0 && (at < 0 || boxes[i].score > boxes[at].score)) at = i;
    if (at < 0) break;
    const { list, axis, mean } = boxes[at];
    const low = list.filter((c) => c.v[axis] <= mean[axis]);
    const high = list.filter((c) => c.v[axis] > mean[axis]);
    boxes.splice(at, 1, measure(low), measure(high));
  }
  // Then lets every colour go to the nearest of them, twice, and averages again
  let palette = boxes.map((b) => b.mean);
  for (let pass = 0; pass < 2; pass++) {
    const sum = palette.map(() => [0, 0, 0, 0]);
    for (const { w, v } of cells) {
      const to = sum[nearestIn(palette, v[0], v[1], v[2])];
      to[3] += w;
      for (let a = 0; a < 3; a++) to[a] += w * v[a];
    }
    palette = palette.map((old, i) => (sum[i][3] ? [0, 1, 2].map((a) => sum[i][a] / sum[i][3]) : old));
  }
  return palette.map((v) => v.map(Math.round));
}

/** GIF's LZW, 8 bits. Where a pixel is already right on screen, either "leave it" or its own colour will do. */
function lzw(index, spare, out) {
  const start = out.length;
  let acc = 0;
  let bits = 0;
  let size = 9;
  const bytes = [];
  const emit = (code) => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      bytes.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
    }
  };
  const table = new Int16Array(4096 * 256).fill(-1);
  const used = [];
  let next = 258;
  const reset = () => {
    for (const k of used) table[k] = -1;
    used.length = 0;
    next = 258;
    size = 9;
  };
  emit(256);
  let code = index[0];
  for (let i = 1; i < index.length; i++) {
    const a = index[i];
    const b = spare[i];
    let k = (code << 8) | a;
    let hit = table[k];
    if (hit < 0 && b !== a) {
      hit = table[(code << 8) | b];
    }
    if (hit >= 0) {
      code = hit;
      continue;
    }
    emit(code);
    if (next < 4096) {
      if (next === 1 << size) size++;
      table[k] = next++;
      used.push(k);
    } else {
      emit(256);
      reset();
    }
    code = a;
  }
  emit(code);
  if (next === 1 << size && size < 12) size++;
  emit(257);
  if (bits) bytes.push(acc & 255);
  out.push(8);
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255);
    out.push(chunk.length, ...chunk);
  }
  out.push(0);
  return out.length - start;
}

async function encodePart({ ffmpeg, input, from, to, width, height }) {
  const n = width * height;
  const shown = new Int16Array(n * 3).fill(-999); // the source each pixel was last drawn from
  const drawn = new Int16Array(n * 3).fill(-999); // and the colour it got
  const off = (p, r, g, b, src) => Math.max(Math.abs(src[p] - r), Math.abs(src[p + 1] - g), Math.abs(src[p + 2] - b));
  const parts = [];
  const encode = (src) => {
    const changed = new Uint8Array(n);
    let x0 = width;
    let x1 = -1;
    let y0 = height;
    let y1 = -1;
    for (let i = 0, p = 0; i < n; i++, p += 3) {
      const moved = off(p, shown[p], shown[p + 1], shown[p + 2], src) > STILL;
      if (moved || off(p, drawn[p], drawn[p + 1], drawn[p + 2], src) > OFF) {
        changed[i] = moved ? 1 : 2;
        const x = i % width;
        const y = (i / width) | 0;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (x1 < 0) return parts.push(null);
    const palette = buildPalette(src, changed, n);
    const cache = new Int16Array(262144).fill(-1);
    const nearest = (r, g, b) => {
      const k = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      if (cache[k] >= 0) return cache[k];
      return (cache[k] = nearestIn(palette, r, g, b));
    };
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const index = new Uint8Array(w * h);
    const spare = new Uint8Array(w * h);
    for (let y = 0, o = 0; y < h; y++) {
      for (let x = 0; x < w; x++, o++) {
        const i = (y0 + y) * width + x0 + x;
        const p = i * 3;
        const c = nearest(src[p], src[p + 1], src[p + 2]);
        const q = palette[c];
        // A correction has to be one
        const draw = changed[i] === 1 || (changed[i] === 2 && off(p, q[0], q[1], q[2], src) < off(p, drawn[p], drawn[p + 1], drawn[p + 2], src));
        if (draw) {
          index[o] = spare[o] = c;
          shown[p] = src[p];
          shown[p + 1] = src[p + 1];
          shown[p + 2] = src[p + 2];
          drawn[p] = q[0];
          drawn[p + 1] = q[1];
          drawn[p + 2] = q[2];
        } else {
          index[o] = CLEAR;
          const same = Math.abs(q[0] - src[p]) + Math.abs(q[1] - src[p + 1]) + Math.abs(q[2] - src[p + 2]) <= STILL;
          spare[o] = same ? c : CLEAR;
        }
      }
    }
    const out = [0x2c, x0 & 255, x0 >> 8, y0 & 255, y0 >> 8, w & 255, w >> 8, h & 255, h >> 8, 0x87];
    for (let i = 0; i < 256; i++) out.push(...(palette[i] ?? [0, 0, 0]));
    lzw(index, spare, out);
    parts.push(Uint8Array.from(out));
  };

  const ff = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", "-start_number", String(from), "-i", input, "-frames:v", String(to - from), "-vf", `scale=${width}:${height}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { stdio: ["ignore", "pipe", "inherit"] });
  const frame = Buffer.alloc(n * 3);
  let filled = 0;
  for await (const chunk of ff.stdout) {
    let at = 0;
    while (at < chunk.length) {
      const take = Math.min(chunk.length - at, frame.length - filled);
      chunk.copy(frame, filled, at, at + take);
      filled += take;
      at += take;
      if (filled === frame.length) {
        encode(frame);
        filled = 0;
      }
    }
  }
  return parts;
}

export async function encodeGif({ ffmpeg, input, count, width, fps, out, workers }) {
  const height = Math.round((width * 9) / 16);
  const size = Math.ceil(count / workers);
  const runs = await Promise.all(
    Array.from({ length: Math.ceil(count / size) }, (_, i) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(fileURLToPath(import.meta.url), {
          workerData: { gif: true, ffmpeg, input, from: i * size, to: Math.min(count, (i + 1) * size), width, height },
        });
        worker.once("message", resolve);
        worker.once("error", reject);
      }),
    ),
  );
  const frames = [];
  for (const data of runs.flat()) {
    if (data || !frames.length) frames.push({ data, ticks: 1 });
    else frames.at(-1).ticks++;
  }
  const word = (v) => [v & 255, v >> 8];
  const bytes = [Buffer.from("GIF89a"), Buffer.from([...word(width), ...word(height), 0x70, 0, 0]), Buffer.from([0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0])];
  for (const { data, ticks } of frames) {
    bytes.push(Buffer.from([0x21, 0xf9, 4, 0x05, ...word(Math.round((ticks * 100) / fps)), CLEAR, 0]), Buffer.from(data));
  }
  bytes.push(Buffer.from([0x3b]));
  writeFileSync(out, Buffer.concat(bytes));
  return { perFrame: runs.flat().map((d) => d?.length ?? 0) };
}

if (!isMainThread && workerData?.gif) parentPort.postMessage(await encodePart(workerData));
