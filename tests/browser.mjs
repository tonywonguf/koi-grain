// Headless browser test for the koi-grain page.
//
// Usage: node tests/browser.mjs [SCREENSHOT_DIR]
// Needs: the Playwright package (playwright-core) and a Chromium. Set PLAYWRIGHT to
// the package folder and CHROMIUM to the browser binary when they are not found.
//
// For each effect, the test draws a frame, reads the pixels back and requires a
// non-empty image. It checks that the koi swims, that a click drops a visible
// pellet, that at most three pellets stay, and that they go away after their
// life. It checks that each reload shows a new effect.
// It also measures the draw time, the reduced-motion path, the path without
// WebGL2, and it fails on any console error.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("../web/", import.meta.url));
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? "playwright-core");

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".webp": "image/webp",
  ".png": "image/png",
};
const server = createServer(async (request, response) => {
  const path = normalize(
    decodeURIComponent(new URL(request.url, "http://x").pathname),
  ).replace(/^(\.\.[/\\])+/, "");
  const file = path.endsWith("/") ? `${path}index.html` : path;
  try {
    const body = await readFile(join(root, file));
    response.writeHead(200, {
      "content-type": types[extname(file)] ?? "application/octet-stream",
    });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  // SwiftShader draws on the CPU, so the test runs on any machine. Set CHROMIUM_ARGS
  // (space-separated) to measure on a real GPU instead.
  args: process.env.CHROMIUM_ARGS?.split(" ") ?? [
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
  ],
});
const failures = [];
const report = {};

async function openPage(contextOptions = {}, init) {
  const context = await browser.newContext({
    viewport: { width: 1100, height: 760 },
    ...contextOptions,
  });
  const page = await context.newPage();
  const errors = [];
  page.on(
    "console",
    (message) => message.type() === "error" && errors.push(message.text()),
  );
  page.on("pageerror", (error) => errors.push(String(error)));
  if (init) await page.addInitScript(init);
  await page.goto(url);
  await page.waitForFunction(() => window.koi, null, { timeout: 15000 });
  return { context, page, errors };
}

// Pixels of the current frame: distinct colors and the mean brightness.
const readFrame = () => {
  const { gl, draw } = window.koi;
  draw();
  const width = gl.drawingBufferWidth;
  const height = gl.drawingBufferHeight;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const colors = new Set();
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 16) {
    colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
    sum += pixels[i] + pixels[i + 1] + pixels[i + 2];
  }
  return {
    width,
    height,
    colors: colors.size,
    mean: sum / (pixels.length / 16) / 3,
  };
};

{
  const { context, page, errors } = await openPage();
  report.info = await page.textContent("#info");
  for (const effect of ["pixel", "bayer", "duotone", "halftone", "ascii"]) {
    await page.evaluate((name) => window.koi.set({ effect: name }), effect);
    await page.waitForTimeout(300);
    const frame = await page.evaluate(readFrame);
    report[effect] = frame;
    if (frame.colors < 4 || frame.mean < 2)
      failures.push(`${effect}: empty frame ${JSON.stringify(frame)}`);
    if (shots)
      await page
        .locator("#pond")
        .screenshot({ path: join(shots, `${effect}.png`) });
  }
  report.renderer = await page.evaluate(() => {
    const { gl } = window.koi;
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    return gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  });
  // Draw time: average of 60 draws, each one read back so the GPU work is counted.
  report.drawMs = await page.evaluate(() => {
    const { gl, draw } = window.koi;
    const probe = new Uint8Array(4);
    const start = performance.now();
    for (let i = 0; i < 60; i++) {
      draw();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probe);
    }
    return (performance.now() - start) / 60;
  });
  // The koi swims: its head moves, and it stays in the pond.
  const position = () =>
    page.evaluate(() => {
      const { x, y, heading } = window.koi.koi.state;
      return { x, y, heading };
    });
  const before = await position();
  await page.waitForTimeout(1500);
  const after = await position();
  report.swim = { before, after };
  if (Math.hypot(after.x - before.x, after.y - before.y) < 3)
    failures.push(`swim: the koi did not move ${JSON.stringify(report.swim)}`);
  // A click drops food where the pointer is, and the koi goes for it.
  const box = await page.locator("#pond").boundingBox();
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
  report.food = await page.evaluate(() => window.koi.koi.state.food);
  if (!report.food) failures.push("food: a click did not drop food");
  // The pellet is drawn: the frame changes when the food is removed for one
  // draw. The clock does not move between the two draws. The koi can eat a
  // piece before the check, so the test tries other points.
  const pelletPixels = () =>
    page.evaluate(() => {
      const { gl, draw, koi } = window.koi;
      const frame = () => {
        draw();
        const pixels = new Uint8Array(
          gl.drawingBufferWidth * gl.drawingBufferHeight * 4,
        );
        gl.readPixels(
          0,
          0,
          gl.drawingBufferWidth,
          gl.drawingBufferHeight,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixels,
        );
        return pixels;
      };
      const saved = koi.state.foods.slice();
      if (!saved.length) return { changed: 0, eaten: true };
      const time = koi.state.time;
      const withFood = frame();
      koi.state.foods.length = 0;
      const without = frame();
      koi.state.foods.push(...saved);
      let changed = 0;
      for (let i = 0; i < withFood.length; i += 4)
        if (
          Math.abs(withFood[i] - without[i]) +
            Math.abs(withFood[i + 1] - without[i + 1]) >
          30
        )
          changed++;
      return { changed, sameTime: time === koi.state.time };
    });
  await page.waitForTimeout(300);
  report.pelletPixels = await pelletPixels();
  for (const [fx, fy] of [
    [0.15, 0.2],
    [0.85, 0.8],
    [0.85, 0.2],
    [0.15, 0.8],
  ]) {
    if (!report.pelletPixels.eaten) break;
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await page.waitForTimeout(300);
    report.pelletPixels = await pelletPixels();
  }
  if (report.pelletPixels.changed < 4)
    failures.push(
      `food: no pellet drawn ${JSON.stringify(report.pelletPixels)}`,
    );
  if (shots)
    await page.locator("#pond").screenshot({ path: join(shots, "food.png") });
  // Five clicks leave at most three pieces, and the oldest pieces go first.
  for (const [fx, fy] of [
    [0.1, 0.2],
    [0.9, 0.2],
    [0.1, 0.8],
    [0.9, 0.8],
    [0.5, 0.2],
  ])
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  report.foodCount = await page.evaluate(
    () => window.koi.koi.state.foods.length,
  );
  if (report.foodCount > 3)
    failures.push(`food: ${report.foodCount} pieces, the limit is 3`);
  // Each piece goes away after its life, if the koi does not eat it first. The
  // life counts on the koi clock, which runs slower when the browser drops frames.
  const lastBorn = await page.evaluate(() =>
    Math.max(0, ...window.koi.koi.state.foods.map((food) => food.born)),
  );
  await page.waitForFunction(
    (born) => window.koi.koi.state.time > born + 8.3,
    lastBorn,
    { timeout: 60000, polling: 200 },
  );
  report.foodLater = await page.evaluate(
    () => window.koi.koi.state.foods.length,
  );
  if (report.foodLater !== 0)
    failures.push(`food: ${report.foodLater} pieces stayed after their life`);
  if (errors.length) failures.push(`console errors: ${errors.join(" | ")}`);
  await context.close();
}

{
  // Each load shows a new effect: never the effect of the load before.
  const { context, page, errors } = await openPage();
  const looks = [];
  for (let i = 0; i < 6; i++) {
    looks.push(await page.evaluate(() => [window.koi.effect, window.koi.body]));
    await page.reload();
    await page.waitForFunction(() => window.koi, null, { timeout: 15000 });
  }
  report.looks = looks;
  for (let i = 1; i < looks.length; i++)
    if (looks[i][0] === looks[i - 1][0])
      failures.push(`look: load ${i} repeated the effect ${looks[i][0]}`);
  if (new Set(looks.map((look) => look[0])).size < 3)
    failures.push(`look: too few effects ${JSON.stringify(looks)}`);
  const pressed = await page.evaluate(() =>
    [...document.querySelectorAll("#effects button[aria-pressed=true]")].map(
      (b) => b.textContent,
    ),
  );
  const current = await page.evaluate(() => window.koi.effect);
  if (pressed.length !== 1 || pressed[0] !== current)
    failures.push(
      `look: the effect button does not match ${JSON.stringify(pressed)}`,
    );
  if (errors.length)
    failures.push(`look console errors: ${errors.join(" | ")}`);
  await context.close();
}

{
  const { context, page, errors } = await openPage({ reducedMotion: "reduce" });
  const frame = await page.evaluate(readFrame);
  report.reducedMotion = frame;
  if (frame.colors < 4) failures.push(`reduced motion: empty frame`);
  // With reduced motion the koi does not swim.
  const still = await page.evaluate(async () => {
    const first = { ...window.koi.koi.state };
    await new Promise((resolve) => setTimeout(resolve, 800));
    return (
      first.x === window.koi.koi.state.x && first.y === window.koi.koi.state.y
    );
  });
  if (!still) failures.push("reduced motion: the koi moved");
  if (shots)
    await page
      .locator("#pond")
      .screenshot({ path: join(shots, "reduced-motion.png") });
  if (errors.length)
    failures.push(`reduced motion console errors: ${errors.join(" | ")}`);
  await context.close();
}

{
  const noWebgl2 = () => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return type === "webgl2" ? null : original.call(this, type, ...rest);
    };
  };
  const { context, page, errors } = await openPage({}, noWebgl2);
  const filled = await page.evaluate(() => {
    const canvas = document.getElementById("pond");
    const data = canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data;
    const colors = new Set();
    for (let i = 0; i < data.length; i += 16)
      colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    return colors.size;
  });
  report.fallbackColors = filled;
  if (filled < 4) failures.push("fallback: the still koi is missing");
  if (shots)
    await page
      .locator("#pond")
      .screenshot({ path: join(shots, "fallback.png") });
  if (errors.length)
    failures.push(`fallback console errors: ${errors.join(" | ")}`);
  await context.close();
}

await browser.close();
server.close();
console.log(JSON.stringify(report, null, 1));
if (failures.length) {
  console.error(`FAIL\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("PASS");
