// Frame time and frame pacing of the old renderer (mountKoi, bayer effect) and
// the pond, at the same CSS size, in headless Chromium.
// Usage: node tests/pond-perf.mjs [--json]
import { fileURLToPath } from "node:url";
import { launch, serve } from "./pond-browser.mjs";

const root = fileURLToPath(new URL("../web/", import.meta.url));
const server = await serve(root);
// POND_GPU=1 uses the real GPU through ANGLE Vulkan; the default is SwiftShader,
// a CPU renderer that stands in for a weak phone GPU.
const gpu = process.env.POND_GPU === "1";
const browser = await launch(gpu ? ["--use-angle=vulkan", "--enable-features=Vulkan"] : []);
const results = {};

const PAGE = (body) => `<!doctype html><html><head><meta charset="utf-8">
<style>body{margin:0;background:#f3efe6} #slot{width:440px;aspect-ratio:3/2}</style></head>
<body><div id="slot"></div><script type="module">${body}</script></body></html>`;

const OLD = PAGE(`
  import { mountKoi } from "/koi-grain.js";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block";
  document.getElementById("slot").append(canvas);
  window.view = await mountKoi(canvas, { base: "/koi", body: "white", effect: "bayer", grain: 0.02 });
`);
const POND = (options) =>
  PAGE(`
  import { mountPond } from "/koi-pond.js";
  window.view = await mountPond(document.getElementById("slot"),
    { base: "/koi", mode: "light", pathSeed: 7, ...${JSON.stringify(options)} });
`);
const NEW = POND({ parallax: false });
const PARALLAX = POND({ parallax: true });

async function measure(name, html, scale) {
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: scale,
  });
  await page.addInitScript(() => {
    window.frameTimes = [];
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      raf((t) => {
        window.frameTimes.push(t);
        cb(t);
      });
  });
  page.on("console", (m) => m.type() === "error" && console.error(name, m.text()));
  page.on("pageerror", (e) => console.error(name, String(e)));
  await page.route("**/test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: html }),
  );
  await page.goto(`${server.url}/test.html`);
  await page.waitForFunction(() => window.view, null, { timeout: 20000 });
  await page.waitForTimeout(500);
  const r = await page.evaluate(async () => {
    const gl = window.view.gl;
    const canvas = gl.canvas;
    // Draw cost: draws with a finish after each, so the GPU time counts.
    // A one-pixel read after each draw waits for the GPU to finish it.
    const pixel = new Uint8Array(4);
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    for (let i = 0; i < 10; i++) {
      window.view.draw();
      sync();
    }
    const n = 60;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      window.view.draw();
      sync();
    }
    const drawMs = (performance.now() - t0) / n;
    // Pacing: the gaps of the renderer's own loop over 4 s.
    window.frameTimes.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const t = window.frameTimes;
    const gaps = t
      .slice(1)
      .map((v, i) => v - t[i])
      .sort((x, y) => x - y);
    const q = (p) =>
      gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))];
    return {
      canvas: `${canvas.width}x${canvas.height}`,
      drawMs: +drawMs.toFixed(3),
      gapP50: +q(0.5).toFixed(2),
      gapP95: +q(0.95).toFixed(2),
      gapMax: +gaps[gaps.length - 1].toFixed(2),
      longFrames: gaps.filter((g) => g > 25).length,
      frames: gaps.length,
      renderer: gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL).slice(0, 60),
    };
  });
  results[`${name}@${scale}x`] = r;
  await page.close();
}

// The tail with and without the phase blend: changed pixels in a box around
// the koi, frame by frame, with a fixed 1/60 s clock.
async function tail(name, options) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.route("**/test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: POND({ parallax: false, waterSpeed: 0, ...options }) }),
  );
  await page.goto(`${server.url}/test.html`);
  await page.waitForFunction(() => window.view, null, { timeout: 20000 });
  results[name] = await page.evaluate(() => {
    const { gl, canvas, koi, shape } = window.view;
    const w = canvas.width;
    const h = canvas.height;
    let previous = null;
    const changes = [];
    for (let i = 0; i < 240; i++) {
      window.view.stepAndDraw(1 / 60);
      const data = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
      if (previous) {
        let changed = 0;
        for (let k = 0; k < data.length; k += 4)
          if (data[k] !== previous[k] || data[k + 1] !== previous[k + 1] || data[k + 2] !== previous[k + 2]) changed++;
        changes.push(changed);
      }
      previous = data;
    }
    const sorted = [...changes].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    return {
      median,
      maxOverMedian: +(sorted.at(-1) / median).toFixed(2),
      p95OverMedian: +(sorted[Math.floor(sorted.length * 0.95)] / median).toFixed(2),
      quietFrames: changes.filter((c) => c < median * 0.5).length,
      frames: changes.length,
    };
  });
  await page.close();
}

try {
  await tail("tail/nearest-phase", { tailBlend: false });
  await tail("tail/blend", { tailBlend: true });
  for (const scale of [1, 3]) {
    await measure("old", OLD, scale);
    await measure("pond", NEW, scale);
    if (scale === 1) await measure("pond+parallax", PARALLAX, scale);
  }
} finally {
  await browser.close();
  await server.close();
}
if (process.argv.includes("--json"))
  console.log(JSON.stringify(results, null, 2));
else console.table(results);
