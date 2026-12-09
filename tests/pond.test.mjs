// Component tests for the koi pond: the shape (web/pond-shape.js), the frame
// helpers (web/pond-frame.js), the swim boundary of web/koi-motion.js, and the
// Bayer threshold of web/koi-pond.js. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { STYLES, createKoi, hashSeed } from "../web/koi-motion.js";
import {
  HARMONICS,
  MAX_STONES,
  fitPond,
  pondShape,
  rimBounds,
  rimDistance,
  rimRadius,
  shapeUniforms,
  stoneAt,
  waterDistance,
} from "../web/pond-shape.js";
import {
  DEFAULT_PALETTE,
  blendPose,
  createClock,
  luminance,
  orderTokens,
  paletteUniform,
  parallaxAim,
  parseColor,
  pickTokens,
  snapshot,
  springStep,
  tailPose,
} from "../web/pond-frame.js";
import { divergence, pondKoi } from "./motion-bench.mjs";
import { bayer } from "../web/koi-pond.js";

const TAU = Math.PI * 2;
const SEEDS = [1, 2, 3, 99, hashSeed("koi-pond", "tonywonguf")];
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// A point on the outer rim at angle theta of the pond frame, in unit space.
function rimPoint(shape, theta) {
  const r = rimRadius(shape, theta);
  const c = Math.cos(shape.rotation);
  const s = Math.sin(shape.rotation);
  const x = Math.cos(theta) * r;
  const y = Math.sin(theta) * r;
  return [x * c - y * s, x * s + y * c];
}

test("the same seed gives the same pond, another seed another pond", () => {
  assert.deepEqual(pondShape(7), pondShape(7));
  assert.notDeepEqual(pondShape(7).harmonics, pondShape(8).harmonics);
});

test("the pond is oblong, and its outline is not a plain ellipse", () => {
  for (const seed of SEEDS) {
    const shape = pondShape(seed);
    const aspect = shape.a / shape.b;
    assert.ok(aspect >= 1.28 && aspect <= 1.42, `aspect ${aspect}`);
    // The harmonics move the outline away from the ellipse by 3 % or more.
    let most = 0;
    for (let i = 0; i < 360; i++) {
      const theta = (i / 360) * TAU;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const ellipse =
        (shape.a * shape.b) / Math.hypot(shape.b * c, shape.a * s);
      most = Math.max(most, Math.abs(rimRadius(shape, theta) / ellipse - 1));
    }
    assert.ok(most > 0.03, `seed ${seed}: largest change ${most}`);
    assert.ok(most < 0.16, `seed ${seed}: not too wild ${most}`);
  }
  assert.equal(pondShape(1, { aspect: 1.3 }).b, 1 / 1.3);
});

test("every harmonic stays inside its range", () => {
  const ranges = [
    [0.012, 0.03],
    [0.025, 0.05],
    [0.018, 0.035],
    [0.008, 0.018],
    [0.004, 0.01],
  ];
  for (const seed of SEEDS) {
    const shape = pondShape(seed);
    assert.equal(shape.harmonics.length, HARMONICS);
    shape.harmonics.forEach(([amplitude, phase], k) => {
      assert.ok(amplitude >= ranges[k][0] && amplitude <= ranges[k][1]);
      assert.ok(phase >= 0 && phase < TAU);
    });
    assert.ok(Math.abs(shape.rotation) <= 0.1);
  }
});

test("the stones close the ring with no gap and have varied lengths", () => {
  for (const seed of SEEDS) {
    const shape = pondShape(seed);
    const stones = shape.stones;
    assert.ok(
      stones.length >= 8 && stones.length <= MAX_STONES,
      `${stones.length} stones`,
    );
    assert.equal(stones[0].start, 0);
    assert.equal(stones.at(-1).end, TAU);
    for (let i = 1; i < stones.length; i++)
      assert.equal(stones[i].start, stones[i - 1].end);
    const arcs = stones.map((s) => s.end - s.start);
    assert.ok(Math.min(...arcs) > 0);
    assert.ok(Math.max(...arcs) / Math.min(...arcs) > 1.4, "lengths vary");
    for (const stone of stones) {
      assert.ok(stone.width >= 0.86 && stone.width <= 1.14);
      assert.ok(stone.outer >= -0.008 && stone.outer <= 0.012);
      assert.ok(Math.abs(stone.skew) <= 0.12);
      assert.ok(Math.abs(stone.tone) <= 1);
    }
    // A coping stone is longer than it is deep, by about two times on average.
    const perimeter = arcs.reduce((sum, arc) => sum + arc, 0) * 0.75;
    assert.ok(perimeter / stones.length > shape.coping);
  }
});

test("stones are laid by arc length: their screen lengths vary less than their angles", () => {
  const shape = pondShape(3);
  // On the long side of the oblong pond, one radian covers more arc. A stone
  // there gets a smaller angle. So angle and arc length disagree.
  const arcLength = (stone) => {
    let sum = 0;
    let prev = null;
    for (let i = 0; i <= 20; i++) {
      const theta =
        shape.theta0 + stone.start + ((stone.end - stone.start) * i) / 20;
      const r = rimRadius(shape, theta) - shape.coping / 2;
      const p = [Math.cos(theta) * r, Math.sin(theta) * r];
      if (prev) sum += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      prev = p;
    }
    return sum;
  };
  const lengths = shape.stones.map(arcLength);
  const total = lengths.reduce((s, v) => s + v, 0);
  const mean = total / lengths.length;
  for (const length of lengths)
    assert.ok(length > 0.5 * mean && length < 1.8 * mean);
});

test("stoneAt finds the stone of an angle and wraps around", () => {
  const shape = pondShape(5);
  shape.stones.forEach((stone, i) => {
    const middle = shape.theta0 + (stone.start + stone.end) / 2;
    assert.equal(stoneAt(shape, middle), i);
    assert.equal(stoneAt(shape, middle - TAU), i);
    assert.equal(stoneAt(shape, middle + 2 * TAU), i);
  });
  assert.equal(stoneAt(shape, shape.theta0), 0);
  assert.equal(stoneAt(shape, shape.theta0 - 1e-9), shape.stones.length - 1);
});

test("rimDistance is negative inside, zero on the rim, positive outside", () => {
  for (const seed of SEEDS) {
    const shape = pondShape(seed);
    assert.ok(rimDistance(shape, 0, 0) < -0.5);
    assert.ok(rimDistance(shape, 3, 0) > 1.5);
    for (let i = 0; i < 24; i++) {
      const [x, y] = rimPoint(shape, (i / 24) * TAU);
      assert.ok(Math.abs(rimDistance(shape, x, y)) < 1e-6);
    }
  }
});

test("rimDistance is close to the true distance near the rim", () => {
  const shape = pondShape(SEEDS[4]);
  const polygon = Array.from({ length: 2000 }, (_, i) =>
    rimPoint(shape, (i / 2000) * TAU),
  );
  let worst = 0;
  for (let i = 0; i < 300; i++) {
    const theta = (i / 300) * TAU * 7.3;
    const [rx, ry] = rimPoint(shape, theta);
    const offset = ((i % 13) / 12 - 0.5) * 0.4; // -0.2..0.2 along the radius
    const r = Math.hypot(rx, ry);
    const x = rx + (rx / r) * offset;
    const y = ry + (ry / r) * offset;
    let best = Infinity;
    for (const [px, py] of polygon)
      best = Math.min(best, Math.hypot(px - x, py - y));
    const approx = Math.abs(rimDistance(shape, x, y));
    worst = Math.max(worst, Math.abs(approx - best));
  }
  assert.ok(worst < 0.012, `worst error ${worst}`);
});

test("waterDistance is the rim distance moved in by the coping less the overhang", () => {
  const shape = pondShape(2);
  for (const [x, y] of [
    [0, 0],
    [0.4, 0.1],
    [-0.7, 0.3],
  ]) {
    assert.ok(
      near(
        waterDistance(shape, x, y),
        rimDistance(shape, x, y) + shape.coping - shape.overhang,
      ),
    );
  }
  assert.ok(shape.coping > shape.overhang);
});

test("rimBounds holds the whole rim, and fitPond keeps it inside the canvas margin", () => {
  for (const seed of SEEDS) {
    const shape = pondShape(seed);
    const [x0, y0, x1, y1] = rimBounds(shape);
    assert.ok(x1 - x0 > y1 - y0, "wider than tall");
    for (const [width, height] of [
      [220, 146],
      [146, 220],
      [300, 120],
    ]) {
      const fit = fitPond(shape, width, height, 3);
      let touches = 0;
      for (let i = 0; i < 720; i++) {
        const [x, y] = rimPoint(shape, (i / 720) * TAU);
        const cx = fit.cx + x * fit.scale;
        const cy = fit.cy + y * fit.scale;
        assert.ok(cx >= 3 - 0.05 && cx <= width - 3 + 0.05, `x ${cx}`);
        assert.ok(cy >= 3 - 0.05 && cy <= height - 3 + 0.05, `y ${cy}`);
        if (Math.min(cx - 3, width - 3 - cx, cy - 3, height - 3 - cy) < 0.5)
          touches++;
      }
      assert.ok(touches > 0, "the pond fills the canvas on one axis");
    }
  }
  assert.ok(fitPond(pondShape(1), 1, 1, 3).scale > 0);
});

test("shapeUniforms packs the stones and the harmonics for the shader", () => {
  const shape = pondShape(4);
  const u = shapeUniforms(shape);
  assert.equal(u.stones.length, 4 * MAX_STONES);
  assert.equal(u.harmonics.length, 2 * HARMONICS);
  shape.stones.forEach((s, i) => {
    assert.ok(near(u.stones[i * 4], s.start, 1e-6));
    assert.ok(near(u.stones[i * 4 + 1], s.width, 1e-6));
    assert.ok(near(u.stones[i * 4 + 2], s.outer, 1e-6));
    assert.ok(near(u.stones[i * 4 + 3], s.skew, 1e-6));
  });
  assert.equal(u.stones[shape.stones.length * 4], 0);
  assert.ok(near(u.harmonics[2], shape.harmonics[1][0], 1e-6));
  assert.ok(near(u.harmonics[3], shape.harmonics[1][1], 1e-6));
  assert.deepEqual(
    u.tones,
    shape.stones.map((s) => s.tone),
  );
});

test("parseColor reads hex and rgb() and refuses the rest", () => {
  assert.deepEqual(parseColor("#ffffff"), [1, 1, 1]);
  assert.deepEqual(parseColor(" #000 "), [0, 0, 0]);
  assert.deepEqual(parseColor("#f80"), [1, 0x88 / 255, 0]);
  assert.deepEqual(parseColor("rgb(255, 0, 51)"), [1, 0, 0.2]);
  assert.deepEqual(parseColor("rgba(10 20 30 / 0.5)"), [
    10 / 255,
    20 / 255,
    30 / 255,
  ]);
  assert.deepEqual(parseColor("rgb(300, 0, 0)"), [1, 0, 0]);
  for (const bad of ["", "red", "#12", "#1234567", null, undefined, 42])
    assert.equal(parseColor(bad), null);
});

test("luminance follows WCAG", () => {
  assert.equal(luminance([0, 0, 0]), 0);
  assert.ok(near(luminance([1, 1, 1]), 1));
  assert.ok(near(luminance([1, 0, 0]), 0.2126));
  assert.ok(near(luminance([0.5, 0.5, 0.5]), 0.21404114, 1e-6));
  assert.ok(near(luminance([0.04, 0.04, 0.04]), 0.04 / 12.92));
});

test("pickTokens takes a mode set, a single set, or the defaults", () => {
  const light = {
    surface: "#ffffff",
    content: "#000000",
    muted: "#808080",
    accent: "#00ff00",
    signal: "#ff0000",
  };
  const dark = { ...light, surface: "#111111", content: "#eeeeee" };
  assert.deepEqual(pickTokens({ light, dark }, false).surface, [1, 1, 1]);
  assert.deepEqual(
    pickTokens({ light, dark }, true).surface,
    parseColor("#111111"),
  );
  assert.deepEqual(
    pickTokens(light, true).surface,
    [1, 1, 1],
    "one set serves both modes",
  );
  const partial = pickTokens({ surface: "#ffffff", accent: "nope" }, false);
  assert.deepEqual(partial.accent, parseColor(DEFAULT_PALETTE.light.accent));
  assert.deepEqual(partial.content, parseColor(DEFAULT_PALETTE.light.content));
  assert.deepEqual(
    pickTokens(null, true).surface,
    parseColor(DEFAULT_PALETTE.dark.surface),
  );
  assert.deepEqual(
    pickTokens({}, false).signal,
    parseColor(DEFAULT_PALETTE.light.signal),
  );
});

test("orderTokens sorts the neutral tokens by lightness and keeps accent and signal last", () => {
  for (const dark of [false, true]) {
    const tokens = pickTokens(DEFAULT_PALETTE, dark);
    const order = orderTokens(tokens);
    assert.ok(luminance(order[0]) <= luminance(order[1]));
    assert.ok(luminance(order[1]) <= luminance(order[2]));
    assert.deepEqual(order[3], tokens.accent);
    assert.deepEqual(order[4], tokens.signal);
    assert.deepEqual(order[0], dark ? tokens.surface : tokens.content);
    assert.deepEqual(order[2], dark ? tokens.content : tokens.surface);
    assert.deepEqual(order[1], tokens.muted);
  }
  const u = paletteUniform(pickTokens(DEFAULT_PALETTE, false));
  assert.equal(u.length, 15);
  assert.deepEqual(
    Array.from(u.slice(9, 12)),
    parseColor(DEFAULT_PALETTE.light.accent).map(Math.fround),
  );
});

test("the clock runs whole steps and keeps the rest for the draw", () => {
  const clock = createClock(1 / 60);
  assert.equal(clock.advance(1 / 30), 2);
  assert.ok(clock.alpha < 1e-6);
  assert.equal(clock.advance(0.01), 0);
  assert.ok(near(clock.alpha, 0.6, 1e-9));
  assert.equal(clock.advance(0.01), 1);
  assert.ok(near(clock.alpha, 0.2, 1e-6));
  assert.equal(clock.advance(-1), 0, "a negative gap counts as zero");
  assert.equal(clock.advance(10), 15, "a long gap is cut to 0.25 s");
  clock.reset();
  assert.equal(clock.alpha, 0);
  assert.equal(createClock(0.1, 1).advance(5), 10);
  assert.equal(createClock().step, 1 / 60);
  // Many small gaps add up to the right number of steps.
  const c = createClock(1 / 60);
  let steps = 0;
  for (let i = 0; i < 144; i++) steps += c.advance(1 / 144);
  assert.ok(near(steps + c.alpha, 60, 1e-6), `${steps} steps`);
});

test("blendPose interpolates, takes the short way round, and moves the tail forward", () => {
  const from = {
    x: 0,
    y: 10,
    heading: 3.0,
    phase: 6.2,
    stroke: 0,
    bend: -1,
    depth: 1,
  };
  const to = {
    x: 10,
    y: 20,
    heading: -3.0,
    phase: 0.1,
    stroke: 1,
    bend: 1,
    depth: 0,
  };
  assert.deepEqual(blendPose(from, to, 0), {
    ...from,
    phase: from.phase % TAU,
  });
  const end = blendPose(from, to, 1);
  assert.ok(
    near(end.x, 10) &&
      near(end.y, 20) &&
      near(end.stroke, 1) &&
      near(end.bend, 1) &&
      near(end.depth, 0),
  );
  assert.ok(near(Math.cos(end.heading), Math.cos(-3.0), 1e-9));
  const mid = blendPose(from, to, 0.5);
  assert.ok(
    near(mid.x, 5) &&
      near(mid.y, 15) &&
      near(mid.stroke, 0.5) &&
      near(mid.bend, 0) &&
      near(mid.depth, 0.5),
  );
  // Heading 3.0 to -3.0 goes through PI, not through 0.
  assert.ok(Math.abs(mid.heading) > 3.0, `heading ${mid.heading}`);
  // The phase goes 6.2 -> 0.1 forward through TAU.
  const phaseMid = mid.phase;
  assert.ok(phaseMid > 6.2 || phaseMid < 0.1, `phase ${phaseMid}`);
  assert.ok(
    near(
      blendPose({ ...from, phase: 1 }, { ...to, phase: 2 }, 0.25).phase,
      1.25,
    ),
  );
});

test("snapshot copies only the draw values", () => {
  const state = {
    x: 1,
    y: 2,
    heading: 3,
    phase: 4,
    stroke: 5,
    bend: 6,
    depth: 7,
    foods: [1],
    time: 9,
  };
  assert.deepEqual(snapshot(state), {
    x: 1,
    y: 2,
    heading: 3,
    phase: 4,
    stroke: 5,
    bend: 6,
    depth: 7,
  });
});

test("tailPose picks the two nearest phases and stroke levels with their shares", () => {
  const grid = { phases: 24, strokes: [0.15, 0.43, 0.72, 1.0], bends: [0] };
  const at = (step) => (step / 24) * TAU;
  let pose = tailPose(grid, at(3.25), 0.15);
  assert.deepEqual(pose.frames, [3, 4, 27, 28]);
  assert.ok(near(pose.phaseMix, 0.25, 1e-9));
  assert.equal(pose.strokeMix, 0);
  pose = tailPose(grid, at(23.5), 0.575);
  assert.deepEqual(
    pose.frames,
    [24 + 23, 24 + 0, 48 + 23, 48 + 0],
    "the last phase blends into the first",
  );
  assert.ok(near(pose.phaseMix, 0.5, 1e-9));
  assert.ok(near(pose.strokeMix, 0.5, 1e-9));
  pose = tailPose(grid, at(-1), 2);
  assert.deepEqual(pose.frames, [48 + 23, 48 + 0, 72 + 23, 72 + 0]);
  assert.equal(pose.strokeMix, 1);
  assert.equal(tailPose(grid, 0, -1).strokeMix, 0);
  const one = tailPose({ phases: 4, strokes: [0.5], bends: [0] }, at(0), 0.9);
  assert.deepEqual(one.frames, [0, 1, 0, 1]);
  assert.equal(one.strokeMix, 0);
});

test("the spring settles with no overshoot, and two half steps equal one full step", () => {
  let s = { x: 0, v: 0 };
  let peak = 0;
  for (let i = 0; i < 120; i++) {
    s = springStep(s, 1, 1 / 60, 6);
    peak = Math.max(peak, s.x);
  }
  assert.ok(near(s.x, 1, 1e-3), `x ${s.x}`);
  assert.ok(peak <= 1 + 1e-9, "critically damped: no overshoot");
  const a = springStep(springStep({ x: 0.3, v: -1 }, 1, 0.05, 6), 1, 0.05, 6);
  const b = springStep({ x: 0.3, v: -1 }, 1, 0.1, 6);
  assert.ok(near(a.x, b.x, 1e-12) && near(a.v, b.v, 1e-12));
  // About 4 / omega seconds to settle within 10 %.
  let t = { x: 0, v: 0 };
  t = springStep(t, 1, 4 / 6, 6);
  assert.ok(t.x > 0.9 && t.x < 0.95, `after 4/omega: ${t.x}`);
  assert.deepEqual(springStep({ x: 1, v: 0 }, 1, 1), { x: 1, v: 0 });
});

test("parallaxAim clamps to -1..1 and mixes pointer and scroll", () => {
  assert.deepEqual(parallaxAim(null, 0), [0, 0]);
  assert.deepEqual(parallaxAim([0.25, 0], 0), [0.5, 0]);
  assert.deepEqual(parallaxAim([5, -5], 0), [1, -0.6]);
  assert.deepEqual(parallaxAim(null, 0.25), [0, 0.3]);
  assert.deepEqual(parallaxAim(null, -9), [0, -0.6]);
  assert.deepEqual(parallaxAim([-0.25, 0.5], 0.5), [-0.5, 1]);
});

for (const behavior of Object.keys(STYLES)) {
  test(`${behavior}: in the stone pond the head stays in the water and the motion stays smooth`, () => {
    for (const seed of [1, 2, 3]) {
      const koi = pondKoi(seed, behavior);
      let previous = { ...koi.state };
      let worst = -Infinity;
      for (let i = 0; i < 90 * 60; i++) {
        koi.step(1 / 60);
        const s = koi.state;
        // waterDistance (via the boundary) is negative in the water.
        const d = koiDistance(koi, s.x, s.y);
        worst = Math.max(worst, d);
        const turn = Math.abs(
          Math.atan2(
            Math.sin(s.heading - previous.heading),
            Math.cos(s.heading - previous.heading),
          ),
        );
        assert.ok(turn < 0.07, `${behavior} seed ${seed} heading step ${turn}`);
        assert.ok(Math.abs(s.bend - previous.bend) < 0.08);
        previous = { ...s };
      }
      assert.ok(
        worst <= -2 + 1e-6,
        `${behavior} seed ${seed}: head ${worst} px from the edge`,
      );
    }
  });
}

// The boundary distance of the bench koi at a point.
function koiDistance(koi, x, y) {
  return koi.boundaryDistance(x, y);
}

test("in the stone pond the koi starts in open water and visits the whole pond", () => {
  const cells = new Set();
  for (const seed of [4, 5, 6, 7]) {
    const koi = pondKoi(seed, "cruise");
    assert.ok(
      koiDistance(koi, koi.state.x, koi.state.y) < -100,
      "starts away from the edge",
    );
    for (let i = 0; i < 60 * 60; i++) {
      koi.step(1 / 60);
      cells.add(
        `${Math.floor(koi.state.x / 60)},${Math.floor(koi.state.y / 60)}`,
      );
      if (koi.state.interest)
        assert.ok(
          koiDistance(koi, koi.state.interest.x, koi.state.interest.y) < -40,
        );
    }
  }
  // The water holds about 45 cells of 60 px; the head reaches most of them.
  assert.ok(cells.size >= 25, `visited ${cells.size} cells`);
});

test("in the stone pond the koi turns back at the curved edge, it never slides along it", () => {
  const koi = pondKoi(8, "dart");
  let near = 0;
  let longest = 0;
  for (let i = 0; i < 90 * 60; i++) {
    koi.step(1 / 60);
    const d = -koiDistance(koi, koi.state.x, koi.state.y);
    near = d < 0.5 * 139 ? near + 1 / 60 : 0;
    longest = Math.max(longest, near);
  }
  assert.ok(longest < 3, `longest stretch near the edge ${longest} s`);
});

test("food outside the water moves in, and the koi eats it", () => {
  const koi = pondKoi(9, "rest");
  koi.feed(-500, -500);
  const food = koi.state.foods[0];
  assert.ok(koiDistance(koi, food.x, food.y) <= -0.4 * 139 * 0.5, "moved in");
  let eaten = false;
  for (let i = 0; i < 25 * 60 && !eaten; i++) {
    koi.step(1 / 60);
    eaten = koi.drain().some((e) => e.type === "eat");
  }
  assert.ok(eaten, "the koi eats the food");
});

test("resize with a boundary keeps the koi in the water", () => {
  const koi = pondKoi(3, "cruise");
  koi.state.x = -50;
  koi.state.y = -50;
  koi.resize(10, 10);
  assert.ok(koiDistance(koi, koi.state.x, koi.state.y) <= -2 + 1e-6);
});

test("with the fixed clock the path is the same at 30, 60, 72 fps and with dropped frames", () => {
  assert.ok(divergence("new", "60", "30") < 0.5 / 139);
  assert.ok(divergence("new", "60", "72") < 0.5 / 139);
  assert.ok(divergence("new", "60", "60-jank") < 0.5 / 139);
  // The old logic drifts apart with the frame rate.
  assert.ok(divergence("old", "60", "72") > 0.1);
});

test("a rectangle koi with no boundary keeps its old behavior", () => {
  const a = createKoi({
    width: 800,
    height: 400,
    length: 130,
    seed: 3,
    pathSeed: 4,
  });
  for (let i = 0; i < 600; i++) a.step(1 / 60);
  assert.ok(
    a.state.x > 0 && a.state.x < 800 && a.state.y > 0 && a.state.y < 400,
  );
  assert.equal(
    a.boundaryDistance(10, 200),
    -10,
    "the rectangle distance is the nearest wall",
  );
});

test("bayer gives the 64 levels of the 8x8 matrix, one per cell, and repeats every 8 cells", () => {
  const seen = new Set();
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) seen.add(bayer(x, y) * 64 - 0.5);
  assert.equal(seen.size, 64);
  assert.equal(Math.min(...seen), 0);
  assert.equal(Math.max(...seen), 63);
  assert.equal(bayer(0, 0), 0.5 / 64);
  assert.equal(bayer(13, 21), bayer(5, 5));
  // The first row of the standard matrix: 0 32 8 40 2 34 10 42.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((x) => bayer(x, 0) * 64 - 0.5), [0, 32, 8, 40, 2, 34, 10, 42]);
  assert.deepEqual([0, 1, 2, 3].map((y) => bayer(0, y) * 64 - 0.5), [0, 48, 12, 60]);
});

// The arc length of a stone on the middle line of the coping, measured finely.
function middleArc(shape, stone) {
  let sum = 0;
  let prev = null;
  for (let i = 0; i <= 400; i++) {
    const theta = shape.theta0 + stone.start + ((stone.end - stone.start) * i) / 400;
    const r = rimRadius(shape, theta) - shape.coping / 2;
    const p = [Math.cos(theta) * r, Math.sin(theta) * r];
    if (prev) sum += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
  }
  return sum;
}

test("each stone covers its own arc length on the middle line of the coping", () => {
  for (const seed of SEEDS) {
    const shape = pondShape(seed);
    const lengths = shape.stones.map((s) => s.length);
    shape.stones.forEach((stone) => {
      const measured = middleArc(shape, stone);
      assert.ok(Math.abs(measured - stone.length) / stone.length < 0.005, `${measured} vs ${stone.length}`);
    });
    // The lengths vary as drawn: 0.6 to 1.5 of a share, so at most 2.5 apart.
    assert.ok(Math.max(...lengths) / Math.min(...lengths) <= 2.5 + 1e-9);
    // The count gives stones about 2.1 times as long as the coping is deep.
    const perimeter = lengths.reduce((a, b) => a + b, 0);
    assert.equal(shape.stones.length, Math.max(8, Math.min(MAX_STONES, Math.round(perimeter / (2.1 * shape.coping)))));
  }
});

test("rimRadius is the ellipse radius times one plus the harmonics k = 1..5", () => {
  const shape = pondShape(11);
  for (const theta of [0, 0.4, 1.3, 2.9, 4.4, 6.0]) {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const ellipse = (shape.a * shape.b) / Math.sqrt((shape.b * c) ** 2 + (shape.a * s) ** 2);
    let wave = 1;
    for (let k = 1; k <= 5; k++) wave += shape.harmonics[k - 1][0] * Math.cos(k * theta + shape.harmonics[k - 1][1]);
    assert.ok(near(rimRadius(shape, theta), ellipse * wave, 1e-12));
  }
});

test("rimDistance divides by the slope factor of the polar curve", () => {
  // An ellipse with aspect 1.42 and no harmonics: on its slanted part the plain
  // radial gap overstates the distance; the slope factor corrects it.
  const shape = { ...pondShape(1, { aspect: 1.42 }), rotation: 0, harmonics: Array.from({ length: 5 }, () => [0, 0]) };
  const theta = 0.7;
  const r = rimRadius(shape, theta);
  const slope = (rimRadius(shape, theta + 0.01) - rimRadius(shape, theta - 0.01)) / 0.02;
  const x = Math.cos(theta) * (r + 0.05);
  const y = Math.sin(theta) * (r + 0.05);
  assert.ok(near(rimDistance(shape, x, y), 0.05 / Math.sqrt(1 + (slope * slope) / (r * r)), 1e-9));
  assert.ok(Math.abs(slope / r) > 0.2, "the test point is on a slanted part");
});

test("stoneAt gives the next stone exactly at a joint", () => {
  const shape = pondShape(6);
  for (let i = 1; i < shape.stones.length; i++) assert.equal(stoneAt(shape, shape.theta0 + shape.stones[i].start + 1e-12), i);
});

test("a koi pushed past the top edge of the stone pond comes back straight down", () => {
  const koi = pondKoi(3, "cruise");
  const cx = koi.state.x;
  // Find the top edge above the start point and go 40 px past it.
  let y = koi.state.y;
  while (koi.boundaryDistance(cx, y) < 0) y -= 1;
  koi.state.x = cx;
  koi.state.y = y - 40;
  koi.resize(10, 10);
  assert.ok(koi.boundaryDistance(koi.state.x, koi.state.y) <= -2 + 1e-6);
  assert.ok(Math.abs(koi.state.x - cx) < 25, `moved sideways ${koi.state.x - cx}`);
});

test("a strongly turned pond keeps its rim at distance zero and inside its box", () => {
  const shape = { ...pondShape(12), rotation: 0.6 };
  const [x0, y0, x1, y1] = rimBounds(shape, 720);
  let hits = [0, 0, 0, 0];
  for (let i = 0; i < 720; i++) {
    const [x, y] = rimPoint(shape, (i / 720) * TAU);
    assert.ok(Math.abs(rimDistance(shape, x, y)) < 1e-6);
    assert.ok(x >= x0 - 1e-9 && x <= x1 + 1e-9 && y >= y0 - 1e-9 && y <= y1 + 1e-9);
    hits = hits.map((h, k) => h + (Math.abs([x - x0, y - y0, x1 - x, y1 - y][k]) < 1e-9 ? 1 : 0));
  }
  assert.deepEqual(hits.map((h) => h > 0), [true, true, true, true], "each side of the box touches the rim");
  // The box of a turned oblong pond is less wide than the unturned one.
  const flat = rimBounds({ ...shape, rotation: 0 }, 720);
  assert.ok(x1 - x0 < flat[2] - flat[0]);
});

test("luminance weights red, green and blue by 0.2126, 0.7152 and 0.0722", () => {
  const lin = (c) => ((c + 0.055) / 1.055) ** 2.4;
  assert.ok(near(luminance([0.5, 0.3, 0.2]), 0.2126 * lin(0.5) + 0.7152 * lin(0.3) + 0.0722 * lin(0.2), 1e-12));
});

test("the rectangle distance is the nearest of the four walls", () => {
  const koi = createKoi({ width: 800, height: 400, length: 130, seed: 1 });
  assert.equal(koi.boundaryDistance(790, 200), -10);
  assert.equal(koi.boundaryDistance(400, 395), -5);
  assert.equal(koi.boundaryDistance(400, 3), -3);
  assert.equal(koi.boundaryDistance(810, 200), 10);
});

// --- Pass 7: the pixel-art pond (thin rim, big koi, pond colors, seasons) ---
import {
  MAX_FLOAT,
  POND_COLORS,
  SEASONS,
  contrastOf,
  ensureContrast,
  floaterUniform,
  floaters,
  fromOklab,
  hueOf,
  mixColor,
  pondColorUniform,
  pondColors,
  seasonIndex,
  toOklab,
} from "../web/pond-frame.js";
import { KOI_LENGTH as POND_KOI_LENGTH } from "../web/koi-pond.js";

const SITE = { rim: 0.075, koiLength: POND_KOI_LENGTH };

test("the rim option sets the coping depth and keeps the same outline and stone order", () => {
  const seed = hashSeed("koi-pond", "tonywonguf");
  const a = pondShape(seed);
  const b = pondShape(seed, { rim: 0.075 });
  assert.equal(a.coping, 0.15);
  assert.equal(b.coping, 0.075);
  assert.deepEqual(b.harmonics, a.harmonics);
  assert.equal(b.rotation, a.rotation);
  assert.equal(b.theta0, a.theta0);
  // A thinner rim gives more, shorter stones, still at most MAX_STONES.
  assert.ok(b.stones.length > a.stones.length);
  assert.ok(b.stones.length <= MAX_STONES);
  // The water reaches further out.
  assert.ok(waterDistance(b, 0.9, 0) < waterDistance(a, 0.9, 0));
});

test("the koi of the pond is the hero: at least 1.7 times the old 0.48 units", () => {
  assert.ok(POND_KOI_LENGTH >= 0.48 * 1.7, `${POND_KOI_LENGTH}`);
  assert.ok(POND_KOI_LENGTH <= 0.48 * 2, `${POND_KOI_LENGTH}`);
});

for (const behavior of Object.keys(STYLES)) {
  test(`${behavior}: the big koi in the thin-rim pond keeps its head in the water and moves smoothly`, () => {
    for (const seed of [1, 2]) {
      const koi = pondKoi(seed, behavior, SITE);
      let previous = { ...koi.state };
      let worst = -Infinity;
      for (let i = 0; i < 60 * 60; i++) {
        koi.step(1 / 60);
        const s = koi.state;
        worst = Math.max(worst, koi.boundaryDistance(s.x, s.y));
        const turn = Math.abs(Math.atan2(Math.sin(s.heading - previous.heading), Math.cos(s.heading - previous.heading)));
        assert.ok(turn < 0.07, `${behavior} seed ${seed} heading step ${turn}`);
        previous = { ...s };
      }
      assert.ok(worst <= -2 + 1e-6, `${behavior} seed ${seed}: head ${worst} px from the edge`);
    }
  });
}

test("the big koi still visits half of the thin-rim pond", () => {
  // Cells of 40 px in swim space: the share of the water cells that the head reaches.
  const cells = new Set();
  const probe = pondKoi(4, "cruise", SITE);
  let water = 0;
  for (let x = 0; x < 800; x += 40)
    for (let y = 0; y < 600; y += 40) if (probe.boundaryDistance(x + 20, y + 20) < 0) water++;
  for (const seed of [4, 5, 6]) {
    const koi = pondKoi(seed, "cruise", SITE);
    for (let i = 0; i < 60 * 60; i++) {
      koi.step(1 / 60);
      cells.add(`${Math.floor(koi.state.x / 40)},${Math.floor(koi.state.y / 40)}`);
    }
  }
  assert.ok(water > 20, `${water} water cells`);
  assert.ok(cells.size / water >= 0.4, `visited ${cells.size} of ${water}`);
});

const hex = (c) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");

test("OKLab goes there and back, and mixColor mixes in OKLab", () => {
  for (const c of [[0, 0, 0], [1, 1, 1], [0.2, 0.5, 0.8], [0.9, 0.3, 0.1]]) {
    const back = fromOklab(toOklab(c));
    c.forEach((v, i) => assert.ok(near(v, back[i], 1e-6), `${c} -> ${back}`));
  }
  assert.deepEqual(mixColor([1, 0, 0], [0, 0, 1], 0), [1, 0, 0]);
  assert.deepEqual(mixColor([1, 0, 0], [0, 0, 1], 1).map((v) => Math.round(v * 1e6) / 1e6), [0, 0, 1]);
  const mid = toOklab(mixColor([0, 0, 0], [1, 1, 1], 0.5));
  assert.ok(near(mid[0], 0.5, 1e-3), `L ${mid[0]}`);
  // Out of gamut values are clamped to 0..1.
  for (const v of fromOklab([0.7, 0.4, 0.4])) assert.ok(v >= 0 && v <= 1);
});

test("contrastOf, ensureContrast and hueOf", () => {
  assert.ok(near(contrastOf([0, 0, 0], [1, 1, 1]), 21, 1e-9));
  assert.equal(contrastOf([0.3, 0.3, 0.3], [0.3, 0.3, 0.3]), 1);
  const c = ensureContrast([0.2, 0.2, 0.2], [0.2, 0.2, 0.2], 3, [1, 1, 1]);
  assert.ok(contrastOf(c, [0.2, 0.2, 0.2]) >= 3);
  // The first step that passes, not the target.
  assert.ok(contrastOf(c, [0.2, 0.2, 0.2]) < 4, `${contrastOf(c, [0.2, 0.2, 0.2])}`);
  // Already passing: the same color.
  assert.deepEqual(ensureContrast([0, 0, 0], [1, 1, 1], 4.5, [1, 0, 0]), fromOklab(toOklab([0, 0, 0])));
  // Impossible: the target.
  assert.deepEqual(ensureContrast([0.5, 0.5, 0.5], [0.5, 0.5, 0.5], 30, [1, 1, 1]), [1, 1, 1]);
  assert.ok(Math.abs(hueOf([0, 0.6, 0]) - 142) < 6, `green ${hueOf([0, 0.6, 0])}`);
  assert.ok(hueOf([1, 0, 0]) < 40, `red ${hueOf([1, 0, 0])}`);
  assert.ok(hueOf([0, 0, 1]) > 250 && hueOf([0, 0, 1]) < 275, `blue ${hueOf([0, 0, 1])}`);
});

// The 8 palettes of the site (tonywonguf.github.io src/content/palettes.json, pass 6).
const SITE_PALETTES = {
  winter: { light: { surface: "#eef6fb", content: "#101d21", muted: "#3c4c53", accent: "#0a6e88", signal: "#af5362" }, dark: { surface: "#0d1417", content: "#e2f2f7", muted: "#a1b5bd", accent: "#9be4fe", signal: "#f3afb6" } },
  spring: { light: { surface: "#fbd8ab", content: "#2f4857", muted: "#4f5e66", accent: "#dc416a", signal: "#045071" }, dark: { surface: "#0b1a1f", content: "#f9ded3", muted: "#c3b2ab", accent: "#fab4b6", signal: "#a6edd0" } },
  summer: { light: { surface: "#f9dbb4", content: "#2d2d43", muted: "#4f4c5a", accent: "#a75293", signal: "#4d887b" }, dark: { surface: "#121624", content: "#f7efd8", muted: "#c1bcae", accent: "#e4a691", signal: "#86d7d1" } },
  autumn: { light: { surface: "#fde6c5", content: "#1e0914", muted: "#4e3b3d", accent: "#8a2f62", signal: "#aa7a22" }, dark: { surface: "#121412", content: "#e9e5c7", muted: "#b9b7a0", accent: "#eee6ab", signal: "#c5bc8e" } },
};

test("pondColors: every name, in 0..1, and the pixel-art contrast gates in all 8 palettes", () => {
  for (const season of Object.keys(SITE_PALETTES))
    for (const mode of ["light", "dark"]) {
      const dark = mode === "dark";
      const tokens = pickTokens(SITE_PALETTES[season][mode], dark);
      const c = pondColors(tokens, dark);
      const tag = `${season} ${mode}`;
      assert.deepEqual(Object.keys(c).sort(), [...POND_COLORS].sort(), tag);
      for (const name of POND_COLORS) for (const v of c[name]) assert.ok(v >= 0 && v <= 1, `${tag} ${name}`);
      // The deep water is one clear step below the flat water (the soft rim dither shows).
      assert.ok(contrastOf(c.water, c.deep) >= 1.3, `${tag} water/deep ${contrastOf(c.water, c.deep)}`);
      assert.ok(luminance(c.deep) < luminance(c.water), `${tag} deep is darker`);
      // The koi reads on the water.
      assert.ok(contrastOf(c.koiLight, c.water) >= 4.5, `${tag} koi ${contrastOf(c.koiLight, c.water)}`);
      assert.ok(contrastOf(c.koiSpot, c.water) >= 2.2, `${tag} spot ${contrastOf(c.koiSpot, c.water)}`);
      // The outline is darker than the water.
      assert.ok(luminance(c.outline) < luminance(c.water), `${tag} outline`);
      // The stones stand out from the page; the highlight is lighter, the shadow darker.
      assert.ok(contrastOf(c.stoneA, tokens.surface) >= 1.8, `${tag} stone/page ${contrastOf(c.stoneA, tokens.surface)}`);
      assert.ok(luminance(c.stoneHi) > luminance(c.stoneA), `${tag} highlight`);
      assert.ok(luminance(c.stoneLo) < luminance(c.stoneB), `${tag} stone shadow`);
      // The seasonal floaters show on the water.
      for (const name of ["petal", "leaf", "pad", "ice"])
        assert.ok(contrastOf(c[name], c.water) >= 1.8, `${tag} ${name} ${contrastOf(c[name], c.water)}`);
    }
});

test("pondColors picks the spot color that shows best, and the greenest token for the pad", () => {
  const t = { surface: "#ffffff", content: "#111111", muted: "#777777", accent: "#1f6f2f", signal: "#ff7a50" };
  const tokens = pickTokens(t, false);
  const c = pondColors(tokens, false);
  const water = c.water;
  const best = contrastOf(tokens.accent, water) >= contrastOf(tokens.signal, water) ? "accent" : "signal";
  assert.equal(best, "signal");
  assert.equal(hex(c.koiSpot), hex(fromOklab(toOklab(tokens.signal))));
  // The pad starts from the green accent.
  assert.ok(Math.abs(hueOf(c.pad) - hueOf(tokens.accent)) < 25, `pad hue ${hueOf(c.pad)}`);
  // The leaf starts from the warm signal (more red than blue).
  assert.ok(Math.abs(hueOf(c.leaf) - hueOf(tokens.signal)) < 25, `leaf hue ${hueOf(c.leaf)}`);
  const u = pondColorUniform(c);
  assert.equal(u.length, POND_COLORS.length * 3);
  assert.deepEqual([...u.slice(0, 3)], c.water.map((v) => Math.fround(v)));
  assert.deepEqual([...u.slice(-3)], c.iceEdge.map((v) => Math.fround(v)));
});

test("seasonIndex maps the season names to the shader numbers", () => {
  assert.deepEqual(SEASONS, ["", "spring", "summer", "autumn", "winter"]);
  assert.equal(seasonIndex("spring"), 1);
  assert.equal(seasonIndex("winter"), 4);
  assert.equal(seasonIndex(undefined), 0);
  assert.equal(seasonIndex("monsoon"), 0);
});

test("floaters: count per season, always in the water, they drift and turn, and are the same for the same time", () => {
  const shape = pondShape(hashSeed("koi-pond", "tonywonguf"), { rim: 0.075 });
  const inside = (x, y) => waterDistance(shape, x, y);
  assert.equal(floaters("spring", 0, inside).length, 5);
  assert.equal(floaters("summer", 0, inside).length, 2);
  assert.equal(floaters("autumn", 0, inside).length, 3);
  assert.equal(floaters("winter", 0, inside).length, 0);
  assert.equal(floaters(undefined, 0, inside).length, 0);
  for (const season of ["spring", "summer", "autumn"]) {
    for (let t = 0; t < 600; t += 7) {
      for (const [x, y, , size] of floaters(season, t, inside))
        assert.ok(inside(x, y) <= -size * 1.3 + 1e-9 || inside(x, y) < -size, `${season} t ${t} at ${x},${y}`);
    }
    const a = floaters(season, 10, inside);
    const b = floaters(season, 40, inside);
    assert.deepEqual(floaters(season, 10, inside), a);
    assert.ok(a.some((f, i) => Math.hypot(f[0] - b[i][0], f[1] - b[i][1]) > 0.01), `${season} drifts`);
    assert.ok(a.some((f, i) => Math.abs(f[2] - b[i][2]) > 0.05), `${season} turns`);
  }
  // Summer: one big pad and one small one.
  const [big, small] = floaters("summer", 0, inside);
  assert.ok(near(small[3], big[3] * 0.55, 1e-12));
  // A floater outside the water is pulled toward the center.
  const pulled = floaters("spring", 0, () => 1, [0, 0]);
  const free = floaters("spring", 0, () => -1, [0, 0]);
  pulled.forEach(([x, y], i) => {
    // 20 steps of 0.92: about 0.19 of the free distance from the center.
    assert.ok(near(Math.hypot(x, y), Math.hypot(free[i][0], free[i][1]) * 0.92 ** 20, 1e-9), `${x},${y}`);
  });
});

test("floaterUniform packs at most MAX_FLOAT floaters, and the rest have size 0", () => {
  const u = floaterUniform([[1, 2, 3, 4], [5, 6, 7, 8]]);
  assert.equal(u.length, MAX_FLOAT * 4);
  assert.deepEqual([...u.slice(0, 8)], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(u.slice(8).every((v) => v === 0));
  const many = Array.from({ length: 9 }, (_, i) => [i, i, i, i + 1]);
  assert.equal(floaterUniform(many)[MAX_FLOAT * 4 - 1], MAX_FLOAT);
});

// --- Pass 7: pinned values (mutation gate) ---

test("floaters: pinned loop values with a center that is not 0 and pulls near the rim", () => {
  // The loop formulas set the look of the drift: a change must be on purpose.
  const inside = (x, y) => Math.hypot(x - 0.1, y + 0.05) - 0.3;
  const pin = {"spring":[[[0.314989062112,0.071457968194,0.7,0.034],[-0.154111425545,-0.042900003383,3.09996,0.034],[0.300305201606,-0.183779165793,5.49992,0.034],[0.087507096825,0.132435716164,7.89988,0.034],[-0.087956080073,-0.200975709394,10.29984,0.034]],[[-0.104691278624,0.070404073237,5.25,0.034],[-0.074304837653,0.126827043454,-1.45004,0.034],[0.333085472653,0.051497333057,10.04992,0.034],[0.33608944521,-0.144219263983,3.34988,0.034],[0.20839315572,-0.259248344983,14.84984,0.034]]],"summer":[[[0.219930917602,0.01775491475,0.7,0.12],[-0.097873517735,-0.044471317834,3.09996,0.066]],[[0.186470307181,0.062659831534,1.22,0.12],[-0.108024975018,-0.00891764919,2.57996,0.066]]],"autumn":[[[0.281966742172,0.052802024279,0.7,0.06],[-0.115079910581,-0.043990562864,3.09996,0.06],[0.284280785477,-0.173076832529,5.49992,0.06]],[[0.016981364162,0.155278077375,3.95,0.06],[-0.082106345701,0.058315020033,-0.15004,0.06],[0.319287369538,-0.020705347705,8.74992,0.06]]]};
  for (const [season, byTime] of Object.entries(pin))
    [0, 13].forEach((t, j) =>
      floaters(season, t, inside, [0.1, -0.05]).forEach((f, i) =>
        f.forEach((v, n) => assert.ok(near(v, byTime[j][i][n], 1e-9), `${season} t ${t} #${i}[${n}] ${v}`)),
      ),
    );
});

test("pondShape takes rim 0 as 0, not as the default", () => {
  assert.equal(pondShape(7, { rim: 0 }).coping, 0);
  assert.equal(pondShape(7).coping, 0.15);
});

test("ensureContrast keeps a color that has exactly the minimum contrast", () => {
  const color = [0.3, 0.5, 0.2];
  const against = [0.05, 0.05, 0.1];
  const first = mixColor(color, [1, 1, 1], 0);
  assert.deepEqual(ensureContrast(color, against, contrastOf(first, against), [1, 1, 1]), first);
});

test("pondColors: the outline is the deep water scaled in OKLab, and the warm and green choices", () => {
  const base = { surface: "#101820", content: "#f0f0f0", muted: "#808080" };
  // Outline: L, a and b all times 0.55.
  const c = pondColors(pickTokens({ ...base, accent: "#3050ff", signal: "#ff5030" }, true), true);
  const [L, a, b] = toOklab(c.deep);
  const o = toOklab(c.outline);
  assert.ok(near(o[0], L * 0.55, 2e-3) && near(o[1], a * 0.55, 2e-3) && near(o[2], b * 0.55, 2e-3), `${o} ${[L, a, b]}`);
  const warmOf = (accent, signal) => {
    const t = pickTokens({ ...base, accent, signal }, true);
    const p = pondColors(t, true);
    const lt = orderTokens(t)[2];
    if (hex(p.leaf) === hex(ensureContrast(t.accent, p.water, 2, lt))) return "accent";
    if (hex(p.leaf) === hex(ensureContrast(t.signal, p.water, 2, lt))) return "signal";
    return "none";
  };
  assert.equal(warmOf("#3050ff", "#ff5030"), "signal"); // blue accent, red signal
  assert.equal(warmOf("#d04040", "#e0c0a0"), "accent"); // more red than blue: 144 against 64
  assert.equal(warmOf("#c00080", "#c0c080"), "accent"); // a tie (same red, same blue) goes to the accent
  const padOf = (accent, signal) => {
    const t = pickTokens({ ...base, accent, signal }, true);
    const p = pondColors(t, true);
    const lt = orderTokens(t)[2];
    if (hex(p.pad) === hex(ensureContrast(t.accent, p.water, 1.8, lt))) return "accent";
    if (hex(p.pad) === hex(ensureContrast(t.signal, p.water, 1.8, lt))) return "signal";
    return "none";
  };
  assert.equal(padOf("#2f8f3f", "#3060d0"), "accent"); // green against blue
  assert.equal(padOf("#3060d0", "#2f8f3f"), "signal");
});

test("foodCells: a whole pellet is 2 x 2 cells, a bitten one 1 cell", async () => {
  const { foodCells } = await import("../web/koi-pond.js");
  assert.equal(foodCells({ bites: 0 }), 2);
  assert.equal(foodCells({}), 2);
  assert.equal(foodCells({ bites: 1 }), 1);
  assert.equal(foodCells({ bites: 2 }), 1);
});
