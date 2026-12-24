// Draws the icon of both apps: Loco, the bot, coming up like the sun.
// Run from the repo root: node scripts/app-icons.mjs, then `npx expo prebuild -p android` in mobile/.
// It needs Edge, which turns the drawing into pixels.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

// Everything is drawn in a 1024 box. Fewer pixels need a taller Loco with bigger eyes.
const SHAPES = {
  large: { cy: 884, r: 480, eyeY: -0.415, eyeSize: 1.1, gap: 0.345, look: 0.045 },
  small: { cy: 866, r: 500, eyeY: -0.36, eyeSize: 1.42, gap: 0.385, look: 0.02 },
  tiny: { cy: 850, r: 520, eyeY: -0.31, eyeSize: 1.75, gap: 0.42, look: 0 },
};
const SKY = [[0.43, "#FFDCB4"], [0.475, "#EFA27C"], [0.54, "#8F6285"], [0.63, "#45417A"], [0.77, "#1F2148"], [1, "#0F1024"]];
const PEARL = [[0, "#FFFFFF"], [0.34, "#F0F3FC"], [0.66, "#CFD8F1"], [0.9, "#9CABDA"], [1, "#7F8FC8"]];
const WARM = "#FFE3C6";
const stops = (list) => list.map(([at, color, alpha = 1]) => `<stop offset="${at}" stop-color="${color}" stop-opacity="${alpha}"/>`).join("");

const sky = `<defs><radialGradient id="sky" gradientUnits="userSpaceOnUse" cx="512" cy="930" r="1060">${stops(SKY)}</radialGradient></defs>
<rect x="-256" y="-256" width="1536" height="1536" fill="url(#sky)"/>`;

function eyes({ cy, r, eyeY, eyeSize, gap, look }, fill) {
  // On a ball, so the eye further round is narrower
  const round = (v) => Math.sqrt(1 - (v / (r * 0.92)) ** 2);
  return [-1, 1]
    .map((side) => {
      const x = (side * gap + look) * r;
      const y = eyeY * r;
      const rx = 0.165 * r * eyeSize * round(x);
      const ry = 0.222 * r * eyeSize * round(y);
      return `<rect x="${512 + x - rx}" y="${cy + y - ry}" width="${rx * 2}" height="${ry * 2}" rx="${rx}" ry="${Math.min(ry, rx * 1.18)}" fill="${fill}"/>`;
    })
    .join("");
}

function loco(name) {
  const shape = SHAPES[name];
  const { cy, r, eyeY } = shape;
  // The shade on one side and the warm edge from the light behind only show at larger sizes
  const light = `<g clip-path="url(#head)">
<path d="M${512 - 1.3 * r} ${cy - 1.3 * r}h${2.6 * r}v${2.6 * r}h${-2.6 * r}z M${512 + 0.92 * r} ${cy - 0.06 * r}a${0.985 * r} ${0.985 * r} 0 1 0 ${-1.97 * r} 0a${0.985 * r} ${0.985 * r} 0 1 0 ${1.97 * r} 0z" fill-rule="evenodd" fill="#5567AE" opacity=".5" filter="url(#soft)"/>
<circle cx="512" cy="${cy}" r="${r * 0.988}" fill="none" stroke="url(#warm)" stroke-width="${r * 0.034}" filter="url(#edge)"/></g>`;
  return `<defs>
<radialGradient id="pearl" gradientUnits="userSpaceOnUse" cx="${512 - 0.24 * r}" cy="${cy - 0.5 * r}" r="${1.5 * r}">${stops(PEARL)}</radialGradient>
<radialGradient id="warm" gradientUnits="userSpaceOnUse" cx="512" cy="${cy - r}" r="${r}">${stops([[0, WARM], [0.55, WARM, 0.55], [1, WARM, 0]])}</radialGradient>
<linearGradient id="ink" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${cy + (eyeY - 0.24) * r}" y2="${cy + (eyeY + 0.24) * r}">${stops([[0, "#2E274E"], [1, "#130F20"]])}</linearGradient>
<clipPath id="head"><circle cx="512" cy="${cy}" r="${r}"/></clipPath>
<filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${r * 0.07}"/></filter>
<filter id="edge" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${r * 0.016}"/></filter>
</defs><circle cx="512" cy="${cy}" r="${r}" fill="url(#pearl)"/>${name === "large" ? light : ""}${eyes(shape, "url(#ink)")}`;
}

/**
 * For themed home screens, which keep only the shape: Loco's whole face, from `ic_stat_bot_awake.xml`. Launchers cut the
 * layer to a circle, and Nothing's then shrinks and centres what is left, where the rising Loco looks too low.
 */
const FACE = "M12,2.2 a9.8,9.8 0 1,1 0,19.6 a9.8,9.8 0 1,1 0,-19.6 z M8.6,8.2 a1.5,1.5 0 0,1 1.5,1.5 v3.2 a1.5,1.5 0 0,1 -3,0 v-3.2 a1.5,1.5 0 0,1 1.5,-1.5 z M15.4,8.2 a1.5,1.5 0 0,1 1.5,1.5 v3.2 a1.5,1.5 0 0,1 -3,0 v-3.2 a1.5,1.5 0 0,1 1.5,-1.5 z";
const oneColour = `<path transform="translate(512 512) scale(32) translate(-12 -12)" d="${FACE}" fill="#fff" fill-rule="evenodd"/>`;

const svg = (px, body, box = "0 0 1024 1024") => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="${box}">${body}</svg>`;
const rounded = (px, shape) =>
  svg(px, `<defs><clipPath id="corners"><rect width="1024" height="1024" rx="236"/></clipPath></defs><g clip-path="url(#corners)">${sky}${loco(shape)}</g>`);
// Android's layers are 108 units wide and a launcher shows about the middle 72, so they go on past the box
const layer = (body) => svg(1024, body, "-256 -256 1536 1536");

const files = {
  "src-tauri/icons/32x32.png": rounded(32, "small"),
  "src-tauri/icons/128x128.png": rounded(128, "large"),
  "src-tauri/icons/128x128@2x.png": rounded(256, "large"),
  "src-tauri/icons/icon.png": rounded(512, "large"),
  // The dashboard, the tray and the taskbar show this one small
  "src/assets/app-icon.png": rounded(128, "small"),
  "mobile/assets/icon.png": rounded(1024, "large"),
  "mobile/assets/android-icon-background.png": layer(sky),
  "mobile/assets/android-icon-foreground.png": layer(loco("large")),
  "mobile/assets/android-icon-monochrome.png": layer(oneColour),
};
const ico = [16, 20, 24, 32, 40, 48, 64, 128, 256].map((px) => [px, rounded(px, px <= 20 ? "tiny" : px <= 40 ? "small" : "large")]);

const page = `(async () => {
  const out = [];
  for (const svg of ${JSON.stringify([...Object.values(files), ...ico.map(([, s]) => s)]).replace(/</g, "\\u003c")}) {
    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await img.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
    canvas.getContext("2d").drawImage(img, 0, 0);
    out.push(canvas.toDataURL("image/png").split(",")[1]);
  }
  document.body.textContent = "[[" + out.join() + "]]";
})();`;

/** An .ico is a list of sizes followed by the pictures. */
function icoFile(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(([px, png], i) => {
    const entry = 6 + 16 * i;
    head[entry] = head[entry + 1] = px % 256;
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(png.length, entry + 8);
    head.writeUInt32LE(at, entry + 12);
    at += png.length;
  });
  return Buffer.concat([head, ...images.map(([, png]) => png)]);
}

const tmp = mkdtempSync(join(tmpdir(), "app-icons-"));
try {
  const html = join(tmp, "page.html");
  writeFileSync(html, `<!doctype html><meta charset="utf-8"><body><script>${page}</script>`);
  const args = ["--headless=new", "--disable-gpu", `--user-data-dir=${join(tmp, "profile")}`, "--virtual-time-budget=20000", "--dump-dom", pathToFileURL(html).href];
  const dom = execFileSync(edge, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: 60_000, stdio: ["ignore", "pipe", "ignore"] });
  const pngs = dom.slice(dom.lastIndexOf("[[") + 2, dom.lastIndexOf("]]")).split(",").map((data) => Buffer.from(data, "base64"));
  const names = Object.keys(files);
  if (pngs.length !== names.length + ico.length) throw new Error(`Edge drew ${pngs.length} pictures`);
  names.forEach((name, i) => writeFileSync(join(root, name), pngs[i]));
  writeFileSync(join(root, "src-tauri/icons/icon.ico"), icoFile(ico.map(([px], i) => [px, pngs[names.length + i]])));
  console.log([...names, "src-tauri/icons/icon.ico"].join("\n"));
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
