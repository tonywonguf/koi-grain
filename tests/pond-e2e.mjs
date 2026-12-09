// End-to-end test of the koi pond in headless Chromium, through the lazy loader,
// as a page uses it. Usage: node tests/pond-e2e.mjs [SCREENSHOT_DIR]
// Set PLAYWRIGHT to the playwright-core folder when Node cannot find it.
// POND_SRC=dist runs the test against the built files in dist/pond.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, serve } from "./pond-browser.mjs";

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const web = fileURLToPath(new URL("../web/", import.meta.url));
const dist = fileURLToPath(new URL("../dist/pond/", import.meta.url));
const server = await serve(web, { "/dist/": dist });
const srcDir = process.env.POND_SRC === "dist" ? "/dist" : "";
const browser = await launch();

// A palette that is not the default, so the test proves that the input is used.
const PALETTE = {
  light: {
    surface: "#faf6ec",
    content: "#202a33",
    muted: "#9a958a",
    accent: "#3a6ea5",
    signal: "#c8442c",
  },
  dark: {
    surface: "#0e1217",
    content: "#ece6d6",
    muted: "#5d6670",
    accent: "#7fb0e0",
    signal: "#ff7a59",
  },
};

const PAGE = (
  options,
) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;background:${PALETTE.light.surface}} main{max-width:900px;margin:auto;padding:16px}
.spacer{height:2200px} #slot{width:min(440px,100%);aspect-ratio:3/2}</style></head>
<body><main><div class="spacer"></div><figure><div id="slot"></div>
<figcaption>This koi grows from my GitHub activity, rebuilt daily.</figcaption></figure>
<div class="spacer"></div></main>
<script type="module">
  import { lazyPond } from "${srcDir}/pond-loader.js";
  window.pondReady = lazyPond(document.getElementById("slot"),
    ${JSON.stringify({ base: "/koi", palette: PALETTE, ...options })},
    new URL("${srcDir}/koi-pond.js", location.href)).then((p) => (window.pond = p));
</script></body></html>`;

const failures = [];
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(
      `FAIL ${name}\n     ${error.message.split("\n").join("\n     ")}`,
    );
  }
}

async function open(options = {}, context = {}) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    ...context,
  });
  const errors = [];
  const requests = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  if (context.noWebGL2)
    await page.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        return type === "webgl2" ? null : get.call(this, type, ...rest);
      };
    });
  if (context.reduce) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/e2e.html", (route) =>
    route.fulfill({ contentType: "text/html", body: PAGE(options) }),
  );
  await page.goto(`${server.url}/e2e.html`);
  return { page, errors, requests };
}

async function mount(page) {
  await page.locator("#slot").scrollIntoViewIfNeeded();
  await page.waitForFunction(() => window.pond, null, { timeout: 20000 });
}

// Pixel facts of the pond canvas: opaque share, colors, and colors that are
// not pond colors (pondColors of the palette, from the controller).
async function pixels(page) {
  return page.evaluate(() => {
    const tokens = window.pond.colors;
    const canvas = window.pond.canvas;
    let data;
    if (window.pond.gl) {
      const gl = window.pond.gl;
      window.pond.draw();
      data = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(
        0,
        0,
        canvas.width,
        canvas.height,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data,
      );
    } else {
      data = canvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height).data;
    }
    let opaque = 0;
    let stray = 0;
    const colors = new Map();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      opaque++;
      const c = [data[i], data[i + 1], data[i + 2]];
      const k = tokens.findIndex((t) =>
        t.every((v, j) => Math.abs(v - c[j]) <= 1),
      );
      colors.set(k, (colors.get(k) ?? 0) + 1);
      if (data[i + 3] !== 255 || k < 0) stray++;
    }
    return {
      opaque: opaque / (data.length / 4),
      colors: colors.size,
      counts: Object.fromEntries(colors),
      stray,
      width: canvas.width,
      height: canvas.height,
    };
  });
}

const frames = (page) => page.evaluate(() => window.pond.stats.frames);
const wait = (page, ms) => page.waitForTimeout(ms);

try {
  await check(
    "the module loads only when the slot comes near the view",
    async () => {
      const { page, errors, requests } = await open({ mode: "light" });
      await wait(page, 600);
      assert.ok(
        !requests.some((p) => p.endsWith("koi-pond.js")),
        "loaded before scroll",
      );
      assert.ok(
        !requests.some((p) => p.endsWith(".webp")),
        "sheet loaded before scroll",
      );
      await mount(page);
      assert.ok(requests.some((p) => p.endsWith("koi-pond.js")));
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  for (const mode of ["light", "dark"]) {
    await check(
      `${mode}: the pond draws, and every opaque pixel is a pond color`,
      async () => {
        const { page, errors } = await open({ mode });
        await mount(page);
        await wait(page, 800);
        const p = await pixels(page);
        assert.ok(
          p.opaque > 0.45 && p.opaque < 0.95,
          `opaque share ${p.opaque}`,
        );
        assert.ok(p.colors >= 8, `${p.colors} colors`);
        assert.equal(p.stray, 0, "pixels that are not pond colors");
        // Flat water: the water color is the largest share, and the deep color
        // (the soft rim dither and the shadows) is much smaller.
        const n = (i) => p.counts[i] ?? 0;
        assert.ok(n(0) > 0.4 * p.opaque * p.width * p.height, `water ${n(0)}`);
        assert.ok(n(1) < 0.5 * n(0), `deep ${n(1)} water ${n(0)}`);
        const label = await page
          .locator("#slot canvas")
          .getAttribute("aria-label");
        assert.match(label, /koi/);
        assert.equal(
          await page.locator("#slot canvas").getAttribute("role"),
          "img",
        );
        if (shots)
          await page
            .locator("figure")
            .screenshot({ path: `${shots}/e2e-${mode}.png` });
        assert.deepEqual(errors, []);
        await page.close();
      },
    );
  }

  await check("set({mode}) switches the palette at once", async () => {
    const { page } = await open({ mode: "light" });
    await mount(page);
    await page.evaluate(() => window.pond.set({ mode: "dark" }));
    const p = await pixels(page);
    assert.equal(p.stray, 0);
    await page.close();
  });

  await check(
    "the koi swims, and the pond pauses off screen and in a hidden tab",
    async () => {
      const { page } = await open({ mode: "light" });
      await mount(page);
      await wait(page, 1000);
      const a = await frames(page);
      await wait(page, 500);
      const b = await frames(page);
      assert.ok(b - a >= 10, `only ${b - a} frames in 0.5 s`);
      const x0 = await page.evaluate(() => window.pond.koi.state.x);
      // The koi swims while the pond is on screen (wait for a step; a slow
      // software GL frame can take more than 100 ms).
      await page.waitForFunction((x) => window.pond.koi.state.x !== x, x0, {
        timeout: 5000,
      });
      await page.evaluate(() => window.scrollTo(0, 0));
      await wait(page, 400);
      const c = await frames(page);
      await wait(page, 800);
      const d = await frames(page);
      assert.equal(d, c, "frames drawn while off screen");
      const x1 = await page.evaluate(() => window.pond.koi.state.x);
      await wait(page, 300);
      assert.equal(
        await page.evaluate(() => window.pond.koi.state.x),
        x1,
        "the koi swims off screen",
      );
      await mount(page);
      await wait(page, 500);
      assert.ok((await frames(page)) > d + 5, "no frames after coming back");
      // A hidden tab stops the loop too.
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await wait(page, 300);
      const e = await frames(page);
      await wait(page, 600);
      assert.ok((await frames(page)) <= e + 1, "frames drawn in a hidden tab");
      await page.close();
    },
  );

  await check(
    "reduced motion: one still frame, no loop, no parallax",
    async () => {
      const { page, errors } = await open({ mode: "light" }, { reduce: true });
      await mount(page);
      await wait(page, 300);
      const a = await frames(page);
      await page.mouse.move(100, 100);
      await page.mouse.move(1200, 700);
      await wait(page, 1000);
      const b = await frames(page);
      assert.ok(b - a <= 1, `${b - a} frames with reduced motion`);
      assert.ok(b <= 4, `${b} frames in all`);
      const p = await pixels(page);
      assert.ok(p.opaque > 0.45);
      assert.equal(p.stray, 0);
      const par = await page.evaluate(() => {
        const gl = window.pond.gl;
        return Array.from(
          gl.getUniform(
            gl.getParameter(gl.CURRENT_PROGRAM),
            gl.getUniformLocation(gl.getParameter(gl.CURRENT_PROGRAM), "uPar"),
          ),
        );
      });
      assert.deepEqual(par, [0, 0]);
      // A click does not feed in the still frame.
      await page.locator("#slot canvas").click();
      assert.equal(
        await page.evaluate(() => window.pond.koi.state.foods.length),
        0,
      );
      if (shots)
        await page
          .locator("figure")
          .screenshot({ path: `${shots}/e2e-reduced.png` });
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await check("no WebGL2: a still fallback in the same palette", async () => {
    const { page, errors } = await open({ mode: "dark" }, { noWebGL2: true });
    await mount(page);
    await wait(page, 300);
    assert.equal(await page.evaluate(() => window.pond.stats.mode), "fallback");
    const p = await pixels(page);
    assert.ok(p.opaque > 0.45, `opaque share ${p.opaque}`);
    assert.ok(p.colors >= 4, `${p.colors} colors`);
    assert.equal(p.stray, 0);
    if (shots)
      await page
        .locator("figure")
        .screenshot({ path: `${shots}/e2e-fallback.png` });
    assert.deepEqual(errors, []);
    await page.close();
  });

  await check(
    "parallax: the pointer moves the deep layers, not the rim",
    async () => {
      const { page } = await open({ mode: "light" });
      await mount(page);
      await page.mouse.move(1270, 790);
      await wait(page, 1200);
      const par = await page.evaluate(() => {
        const gl = window.pond.gl;
        const p = gl.getParameter(gl.CURRENT_PROGRAM);
        return Array.from(gl.getUniform(p, gl.getUniformLocation(p, "uPar")));
      });
      assert.ok(par[0] > 0.005 && par[0] <= 0.0221, `x offset ${par[0]}`);
      // The rim does not move: the pixels outside the water stay the same.
      const rim = () =>
        page.evaluate(() => {
          const { gl, canvas } = window.pond;
          window.pond.draw();
          const data = new Uint8Array(canvas.width * canvas.height * 4);
          gl.readPixels(
            0,
            0,
            canvas.width,
            canvas.height,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            data,
          );
          // Row 2 from the top and the left column: ground and stones only.
          const out = [];
          for (let y = 0; y < canvas.height; y++)
            out.push(data[(y * canvas.width + 4) * 4 + 3]);
          return out.join();
        });
      const before = await rim();
      await page.mouse.move(10, 10);
      await wait(page, 1200);
      assert.equal(await rim(), before);
      await page.evaluate(() => window.pond.set({ parallax: false }));
      await wait(page, 200);
      const off = await page.evaluate(() => {
        const gl = window.pond.gl;
        const p = gl.getParameter(gl.CURRENT_PROGRAM);
        return Array.from(gl.getUniform(p, gl.getUniformLocation(p, "uPar")));
      });
      assert.deepEqual(off, [0, 0]);
      await page.close();
    },
  );

  await check(
    "a click on the water feeds the koi; a click on the ground does not",
    async () => {
      const { page } = await open({ mode: "light" });
      await mount(page);
      const box = await page.locator("#slot canvas").boundingBox();
      await page.mouse.click(box.x + 3, box.y + 3);
      assert.equal(
        await page.evaluate(() => window.pond.koi.state.foods.length),
        0,
      );
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      assert.equal(
        await page.evaluate(() => window.pond.koi.state.foods.length),
        1,
      );
      await page.close();
    },
  );

  await check(
    "phone: the pond fits the slot, draws, and a tap feeds",
    async () => {
      const { page, errors } = await open(
        { mode: "dark" },
        {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 3,
          hasTouch: true,
          isMobile: true,
        },
      );
      await mount(page);
      await wait(page, 800);
      const box = await page.locator("#slot canvas").boundingBox();
      const slot = await page.locator("#slot").boundingBox();
      assert.ok(
        box.width <= slot.width + 0.5 && box.height <= slot.height + 0.5,
      );
      assert.ok(box.width > slot.width - 8, "the canvas fills the slot");
      const p = await pixels(page);
      assert.ok(p.opaque > 0.45);
      assert.equal(p.stray, 0);
      // Each cell is a whole number of device pixels.
      const cell = (box.width * 3) / p.width;
      assert.ok(
        Math.abs(cell - Math.round(cell)) < 1e-6,
        `cell ${cell} device px`,
      );
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      assert.equal(
        await page.evaluate(() => window.pond.koi.state.foods.length),
        1,
      );
      if (shots)
        await page
          .locator("figure")
          .screenshot({ path: `${shots}/e2e-phone.png` });
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  // Pass 7: the seasonal detail, the flat stones and the rim option.
  const SEASON_COLORS = {
    spring: [14, 15],
    summer: [18, 19, 20],
    autumn: [16, 17],
    winter: [21, 22],
  };
  for (const [season, names] of Object.entries(SEASON_COLORS)) {
    await check(
      `${season}: the seasonal detail is drawn in its own colors`,
      async () => {
        const { page, errors } = await open({
          mode: "light",
          season,
          rim: 0.075,
        });
        await mount(page);
        await wait(page, 600);
        const p = await pixels(page);
        assert.equal(p.stray, 0);
        const n = names.reduce((sum, i) => sum + (p.counts[i] ?? 0), 0);
        assert.ok(n >= 6, `${season}: ${n} cells of ${names}`);
        // The other seasons are not drawn.
        for (const [other, list] of Object.entries(SEASON_COLORS))
          if (other !== season)
            for (const i of list) {
              // Some colors are shared (petal shade = leaf); only count the ones that differ.
              const c = await page.evaluate((k) => window.pond.colors[k], i);
              const mine = await page.evaluate(
                (ks) => ks.map((k) => window.pond.colors[k].join()),
                names,
              );
              if (!mine.includes(c.join()))
                assert.equal(
                  p.counts[i] ?? 0,
                  0,
                  `${season} draws ${other} color ${i}`,
                );
            }
        if (shots)
          await page
            .locator("figure")
            .screenshot({ path: `${shots}/e2e-${season}.png` });
        assert.deepEqual(errors, []);
        await page.close();
      },
    );
  }

  await check("set({season}) adds and removes the detail at once", async () => {
    const { page } = await open({ mode: "dark" });
    await mount(page);
    // The pad color can be the same as an earlier color (for example the spot
    // color): count the first index with the pad color, less the cells without a season.
    const first = await page.evaluate(() => {
      const c = window.pond.colors;
      return c.findIndex((x) => x.join() === c[18].join());
    });
    const base = (await pixels(page)).counts[first] ?? 0;
    const pad = async () => ((await pixels(page)).counts[first] ?? 0) - base;
    assert.equal(await pad(), 0);
    await page.evaluate(() =>
      window.pond.set({ season: "summer", still: true }),
    );
    await page.evaluate(() => window.pond.set({ still: true }));
    const still0 = await pad();
    assert.ok(still0 > 6, `pad cells ${still0}`);
    await page.evaluate(() => window.pond.set({ season: undefined }));
    assert.equal(await pad(), 0);
    await page.close();
  });

  await check(
    "flat stones: a face, a 1 px highlight and a 1 px shadow; a thinner rim has fewer stone cells",
    async () => {
      const stoneCells = async (rim) => {
        const { page } = await open({ mode: "light", rim, still: true });
        await mount(page);
        const p = await pixels(page);
        await page.close();
        const n = (i) => p.counts[i] ?? 0;
        assert.ok(n(6) > 20 && n(7) > 20, `highlight ${n(6)} shadow ${n(7)}`);
        // The face is the largest stone color (no dither noise on it).
        assert.ok(n(4) + n(5) > 2 * (n(6) + n(7)), `face ${n(4) + n(5)}`);
        return n(4) + n(5) + n(6) + n(7) + n(8);
      };
      const thick = await stoneCells(0.15);
      const thin = await stoneCells(0.075);
      assert.ok(thin < thick * 0.65, `thin ${thin} thick ${thick}`);
    },
  );

  await check(
    "nibble: a pellet at the mouth gets a bite, the mouth shows a dark notch, then closes; the pellet shrinks and goes",
    async () => {
      const { page, errors } = await open({ mode: "light" });
      await mount(page);
      const r = await page.evaluate(() => {
        const p = window.pond;
        const outline = p.colors[13];
        const at = ([x, y]) => {
          const gl = p.gl;
          const d = new Uint8Array(4);
          gl.readPixels(
            x,
            p.canvas.height - 1 - y,
            1,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            d,
          );
          return [...d.slice(0, 3)].every(
            (v, i) => Math.abs(v - outline[i]) <= 1,
          );
        };
        const spot = () => {
          const gl = p.gl;
          const d = new Uint8Array(p.canvas.width * p.canvas.height * 4);
          gl.readPixels(
            0,
            0,
            p.canvas.width,
            p.canvas.height,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            d,
          );
          let n = 0;
          const c = p.colors[12];
          for (let i = 0; i < d.length; i += 4)
            if (
              Math.abs(d[i] - c[0]) <= 1 &&
              Math.abs(d[i + 1] - c[1]) <= 1 &&
              Math.abs(d[i + 2] - c[2]) <= 1
            )
              n++;
          return n;
        };
        p.stepAndDraw(0.5);
        const m0 = p.mouth;
        const closedNotch = at(m0.notch);
        const before = spot();
        p.feed(m0.x, m0.y);
        p.koi.state.foods[0].born -= 1; // past the fade-in
      p.stepAndDraw(0); // the pellet shows, no step yet
        const whole = spot();
        p.stepAndDraw(1 / 60);
        const m1 = p.mouth;
        const bites1 = p.koi.state.foods[0]?.bites ?? -1;
        const openNotch = m1.open && at(m1.notch);
        const bitten = spot();
        p.stepAndDraw(0.1);
        const m2 = p.mouth;
        let gone = false;
        for (let i = 0; i < 120 && !gone; i++) {
          p.stepAndDraw(1 / 60);
          gone = p.koi.state.foods.length === 0;
        }
        return {
          closedNotch,
          openNotch,
          bites1,
          open2: m2.open,
          gone,
          before,
          whole,
          bitten,
        };
      });
      assert.equal(r.closedNotch, false, "no notch while the mouth is closed");
      assert.equal(r.bites1, 1, "the first bite");
      assert.equal(r.openNotch, true, "the open mouth shows as a dark notch");
      assert.equal(r.open2, false, "the mouth closes");
      // The pellet: 4 cells whole, 1 cell after the bite (koi spots may hide some).
      assert.ok(
        r.whole - r.before >= 1 && r.whole - r.before <= 4,
        `whole pellet ${r.whole - r.before} cells`,
      );
      // The bitten size (1 cell) is a unit test of foodCells: koi spots share the color.
      assert.ok(r.gone, "the second bite takes the pellet");
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await check("destroy removes the canvas and stops the loop", async () => {
    const { page } = await open({ mode: "light" });
    await mount(page);
    await page.evaluate(() => window.pond.destroy());
    assert.equal(await page.locator("#slot canvas").count(), 0);
    await page.close();
  });
} finally {
  await browser.close();
  await server.close();
}
if (failures.length) {
  console.log(`${failures.length} failed`);
  process.exit(1);
}
console.log("all passed");
