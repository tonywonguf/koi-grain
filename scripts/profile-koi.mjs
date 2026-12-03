// Render the koi of a day as a looping animation for a GitHub profile README.
//
// Usage: node scripts/profile-koi.mjs OUT.webp|OUT.gif [--date YYYY-MM-DD] [--width 720]
//          [--height 315] [--fps 12] [--quality 45] [--colors 128] [--seconds N]
// Needs: ffmpeg, the Playwright package (playwright-core) and a Chromium. Set
// PLAYWRIGHT to the package folder and CHROMIUM to the browser binary when they
// are not found. The script reads the baked koi in web/koi.
//
// The koi swims on a looping path (web/koi-loop.js), so its pose at the end of
// the animation is its pose at the start. The water moves with time and does not
// loop, so the last second of the animation fades into the first second.
import { createServer } from "node:http";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  openSync,
  writeSync,
  closeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { EFFECTS } from "../web/koi-grain.js";
import { dailyLook } from "../web/koi-loop.js";

const args = process.argv.slice(2);
// The output path is the first argument that is not an option or its value.
const out = args.find(
  (a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")),
);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
if (!out) {
  console.error(
    "Usage: node scripts/profile-koi.mjs OUT.webp|OUT.gif [--date YYYY-MM-DD] [--width 720] [--height 315] [--fps 12] [--quality 45] [--colors 128] [--seconds N]",
  );
  process.exit(2);
}
const date = option("date", new Date().toISOString().slice(0, 10));
const width = Number(option("width", 720));
const height = Number(option("height", 315));
const fps = Number(option("fps", 12));
const colors = Number(option("colors", 128));
const quality = Number(option("quality", 45));
const seconds = option("seconds");

const root = fileURLToPath(new URL("../web/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "koi/koi.json"), "utf8"));
const look = dailyLook(date, EFFECTS, Object.keys(manifest.bodies).sort());

// The render page: one canvas at the size of the animation, and the renderer.
const page = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#000}
canvas{display:block;width:${width}px;height:${height}px}</style>
<canvas id="pond"></canvas>
<script type="module">
import { mountKoi } from "./koi-grain.js";
import { loopPath } from "./koi-loop.js";
const koi = await mountKoi(document.getElementById("pond"), {
  effect: ${JSON.stringify(look.effect)}, body: ${JSON.stringify(look.body)},
  cell: 3, grain: 0.02, still: false, pondLengths: 2.8, seed: ${look.seed}, pathSeed: ${look.seed} });
const view = koi.view;
// The loop stays in the visible part of the pond, so the whole koi is in the image.
const o = view.overscan;
const path = loopPath({ width: view.pond[0] - 2 * o, height: view.pond[1] - 2 * o, length: view.length, seed: ${look.seed}, depth: 0.3, margin: 0.75 });
// One frame: the pose of the loop at time t, drawn at water time w, read back.
function pixels(t, w) {
  const pose = path.at(t);
  koi.draw({ time: w, ...pose, x: pose.x + o, y: pose.y + o });
  const { gl } = koi;
  const data = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, data);
  return data;
}
window.render = { period: path.period, beats: path.beats,
  size: [koi.gl.drawingBufferWidth, koi.gl.drawingBufferHeight],
  frame(t, period, fade) {
    let data = pixels(t, t);
    const start = period - fade;
    if (t > start) {
      // Fade into the first frames: same koi pose, water of the start.
      const other = pixels(t, t - period);
      const x = (t - start) / fade;
      const w = x * x * (3 - 2 * x);
      for (let i = 0; i < data.length; i++) data[i] = Math.round(data[i] * (1 - w) + other[i] * w);
    }
    let text = "";
    for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
    return btoa(text);
  } };
</script>`;

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".webp": "image/webp",
  ".png": "image/png",
};
const server = createServer((request, response) => {
  const path = normalize(
    decodeURIComponent(new URL(request.url, "http://x").pathname),
  ).replace(/^(\.\.[/\\])+/, "");
  if (path === "/__render.html") {
    response.writeHead(200, { "content-type": "text/html" });
    return response.end(page);
  }
  try {
    const body = readFileSync(join(root, path));
    response.writeHead(200, {
      "content-type": types[extname(path)] ?? "application/octet-stream",
    });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: [
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
  ],
});
const tab = await browser.newPage({
  viewport: { width, height },
  deviceScaleFactor: 1,
});
const errors = [];
tab.on("pageerror", (error) => errors.push(String(error)));
// No animation loop: the script draws each frame itself.
await tab.addInitScript(() => {
  window.requestAnimationFrame = () => 1;
});
await tab.goto(`http://127.0.0.1:${server.address().port}/__render.html`);
await tab
  .waitForFunction(() => window.render, null, { timeout: 30000 })
  .catch(() => {});
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
const info = await tab.evaluate(() => ({
  period: window.render.period,
  beats: window.render.beats,
  size: window.render.size,
}));
const period = seconds ? Number(seconds) : info.period;
const count = Math.max(2, Math.round(period * fps));
const fade = Math.min(1, period / 4);

const work = mkdtempSync(join(tmpdir(), "profile-koi-"));
const raw = join(work, "frames.rgba");
const file = openSync(raw, "w");
for (let i = 0; i < count; i++) {
  const base64 = await tab.evaluate(
    ([t, p, f]) => window.render.frame(t, p, f),
    [(i * period) / count, period, fade],
  );
  // A write can be short, for example on a full tmpfs. Write until all bytes are out.
  const buffer = Buffer.from(base64, "base64");
  let written = 0;
  while (written < buffer.length)
    written += writeSync(file, buffer, written, buffer.length - written);
}
closeSync(file);
const expected = count * info.size[0] * info.size[1] * 4;
if (statSync(raw).size !== expected) {
  console.error(
    `profile-koi: the frames file has ${statSync(raw).size} bytes, not ${expected}`,
  );
  process.exit(1);
}
await browser.close();
server.close();

// Two passes: one palette for the whole loop, then the frames with it. The
// effects are already dithered, so the palette step adds no dither.
const [w, h] = info.size;
const input = [
  "-f",
  "rawvideo",
  "-pix_fmt",
  "rgba",
  "-s",
  `${w}x${h}`,
  "-framerate",
  String(count / period),
  "-i",
  raw,
];
const palette = join(work, "palette.png");
const ffmpeg = (list) => {
  const result = spawnSync("ffmpeg", ["-loglevel", "error", "-y", ...list], {
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
};
if (out.endsWith(".webp")) {
  // Animated WebP: lossy frames, much smaller than a GIF of moving water.
  ffmpeg([
    ...input,
    "-vf",
    "vflip",
    "-c:v",
    "libwebp",
    "-lossless",
    "0",
    "-quality",
    String(quality),
    "-compression_level",
    "6",
    "-loop",
    "0",
    out,
  ]);
} else {
  ffmpeg([
    ...input,
    "-vf",
    `vflip,palettegen=max_colors=${colors}:stats_mode=full`,
    palette,
  ]);
  ffmpeg([
    ...input,
    "-i",
    palette,
    "-lavfi",
    "[0:v]vflip[v];[v][1:v]paletteuse=dither=none",
    "-loop",
    "0",
    out,
  ]);
}
if (process.env.KEEP_FRAMES) console.error(`frames kept in ${raw}`);
else rmSync(work, { recursive: true, force: true });

const report = {
  out,
  date,
  effect: look.effect,
  body: look.body,
  period: +period.toFixed(3),
  beats: info.beats,
  frames: count,
  fps: +(count / period).toFixed(3),
  size: [w, h],
  bytes: statSync(out).size,
};
writeFileSync(`${out}.json`, `${JSON.stringify(report, null, 1)}\n`);
console.log(JSON.stringify(report));
