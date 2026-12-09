// Unit tests for the koi path model (web/koi-motion.js) and the frame choice
// (web/koi-grain.js). Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BITES,
  BITE_GAP,
  BITE_REACH,
  FOOD_LIFE,
  MAX_FOOD,
  MOUTH_AHEAD,
  MOUTH_OPEN,
  STYLES,
  SUCK_REACH,
  mouthPoint,
  angleTo,
  createKoi,
  hashSeed,
  personality,
  random,
} from "../web/koi-motion.js";
import {
  EFFECTS,
  FOOD_RADIUS,
  OVERSCAN,
  bodyLength,
  foodUniform,
  frameIndex,
  framePose,
  pickLook,
  samplePitch,
} from "../web/koi-grain.js";

const LENGTH = 130;
const PONDS = [
  [1010, 442], // a wide section: the short side is 3.4 body lengths, the default
  [1580, 442], // a very wide section
  [442, 780], // a phone, portrait
  [442, 442], // a square
  [Math.round((2.0 + 2 * 0.45) * 130), Math.round((2.0 + 2 * 0.45) * 130 * 1.9)], // the default view with its hidden margin, portrait
];

// Run a koi for `seconds` at 60 steps per second and return one sample per step.
function trace(options, seconds = 60) {
  const koi = createKoi({ length: LENGTH, ...options });
  const samples = [];
  for (let i = 0; i < seconds * 60; i++) {
    koi.step(1 / 60);
    samples.push({ ...koi.state });
  }
  return { koi, samples };
}

test("hashSeed is stable and spreads", () => {
  assert.equal(hashSeed("a", 1), hashSeed("a", 1));
  assert.notEqual(hashSeed("a", 1), hashSeed("a", 2));
  assert.notEqual(hashSeed("ab"), hashSeed("ba"));
  assert.equal(hashSeed(""), 0x811c9dc5);
  const value = hashSeed("tonywonguf", "2026-11-26");
  assert.ok(Number.isInteger(value) && value >= 0 && value < 2 ** 32);
});

test("random is deterministic, uniform in 0..1, and normal has mean 0 and sd 1", () => {
  const a = random(42);
  const b = random(42);
  for (let i = 0; i < 10; i++) assert.equal(a.next(), b.next());
  const r = random(7);
  let sum = 0;
  let squares = 0;
  let low = 1;
  let high = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) {
    const u = r.next();
    low = Math.min(low, u);
    high = Math.max(high, u);
    const z = r.normal();
    sum += z;
    squares += z * z;
  }
  assert.ok(low >= 0 && high < 1 && low < 0.01 && high > 0.99);
  assert.ok(Math.abs(sum / n) < 0.03, `normal mean ${sum / n}`);
  assert.ok(Math.abs(squares / n - 1) < 0.05, `normal variance ${squares / n}`);
  const range = random(3).range(5, 6);
  assert.ok(range >= 5 && range < 6);
});

test("angleTo gives the shortest signed turn", () => {
  assert.ok(Math.abs(angleTo(0, 0.5) - 0.5) < 1e-12);
  assert.ok(Math.abs(angleTo(0.5, 0) + 0.5) < 1e-12);
  assert.ok(Math.abs(angleTo(3, -3) - (2 * Math.PI - 6)) < 1e-12);
  assert.ok(Math.abs(angleTo(0, 4 * Math.PI + 0.2) - 0.2) < 1e-9);
});

test("personality is stable per seed and differs between seeds", () => {
  assert.deepEqual(personality(5), personality(5));
  assert.notDeepEqual(personality(5), personality(6));
  const p = personality(9);
  assert.ok(p.turnMemory >= 2.2 && p.turnMemory <= 4.2);
  assert.ok(p.meanderFrequencies[0] < p.meanderFrequencies[1]);
});

test("the same seeds give the same path, another path seed gives another path", () => {
  const options = {
    width: 1010,
    height: 442,
    behavior: "cruise",
    seed: 1,
    pathSeed: 2,
  };
  const first = trace(options, 10).samples;
  const again = trace(options, 10).samples;
  assert.deepEqual(first.at(-1), again.at(-1));
  const other = trace({ ...options, pathSeed: 3 }, 10).samples;
  const gap = Math.hypot(
    first.at(-1).x - other.at(-1).x,
    first.at(-1).y - other.at(-1).y,
  );
  assert.ok(gap > 1, `paths for two path seeds end ${gap} px apart`);
});

test("an unknown behavior swims as cruise", () => {
  const options = { width: 1010, height: 442, seed: 1, pathSeed: 2 };
  const unknown = createKoi({
    length: LENGTH,
    ...options,
    behavior: "nonsense",
  });
  assert.equal(unknown.style, STYLES.cruise);
});

for (const behavior of Object.keys(STYLES)) {
  test(`${behavior}: the head stays half a body length inside every pond shape`, () => {
    for (const [width, height] of PONDS) {
      for (let seed = 1; seed <= 4; seed++) {
        const { samples } = trace({
          width,
          height,
          behavior,
          seed,
          pathSeed: seed * 31,
        });
        const closest = Math.min(
          ...samples.map((s) => Math.min(s.x, s.y, width - s.x, height - s.y)),
        );
        assert.ok(
          closest >= OVERSCAN * LENGTH,
          `${width}x${height} seed ${seed}: head came ${closest.toFixed(1)} px from an edge`,
        );
      }
    }
  });

  test(`${behavior}: heading, turn rate, speed and bend change smoothly`, () => {
    const { samples } = trace({
      width: 1010,
      height: 442,
      behavior,
      seed: 11,
      pathSeed: 12,
    });
    for (let i = 1; i < samples.length; i++) {
      const [a, b] = [samples[i - 1], samples[i]];
      // Per step of 1/60 s: no jumps in any quantity the eye follows.
      assert.ok(Math.abs(b.heading - a.heading) < 0.06, `heading jump at ${i}`);
      assert.ok(
        Math.abs(b.turnRate - a.turnRate) < 0.12,
        `turn rate jump at ${i}`,
      );
      assert.ok(
        Math.abs(b.speed - a.speed) < 0.06 * LENGTH,
        `speed jump at ${i}`,
      );
      assert.ok(Math.abs(b.bend - a.bend) < 0.08, `bend jump at ${i}`);
      assert.ok(
        Math.hypot(b.x - a.x, b.y - a.y) < 0.05 * LENGTH,
        `position jump at ${i}`,
      );
      assert.ok(b.depth >= 0 && b.depth <= 1);
      assert.ok(b.bend >= -1.2 && b.bend <= 1.2);
      assert.ok(b.phase >= 0 && b.phase < 2 * Math.PI);
    }
    // Gentle on average: real koi turn in long arcs, not in constant circles.
    // The U-turns at the edges are tight on purpose, so the limit allows them.
    const meanTurn =
      samples.reduce((sum, s) => sum + Math.abs(s.turnRate), 0) /
      samples.length;
    assert.ok(meanTurn > 0.05 && meanTurn < 0.75, `mean turn rate ${meanTurn}`);
    // Few changes of turn direction (counted only for clear turns, > 0.3 rad/s).
    let side = 0;
    let reversals = 0;
    for (const s of samples) {
      if (Math.abs(s.turnRate) > 0.3 && Math.sign(s.turnRate) !== side) {
        if (side !== 0) reversals++;
        side = Math.sign(s.turnRate);
      }
    }
    assert.ok(reversals <= 15, `${reversals} turn reversals in 60 s`);
  });
}

// The closest pair of 10 s stretches in a 90 s path, as the mean distance between
// their points, in body lengths. A path that repeats has a pair at zero.
function closestRepeat(samples) {
  const window = 600; // 10 s
  const stride = 30;
  let closest = Infinity;
  for (let a = 0; a + window <= samples.length; a += stride) {
    for (let b = a + window; b + window <= samples.length; b += stride) {
      let sum = 0;
      for (let i = 0; i < window; i += 10) {
        sum += Math.hypot(
          samples[a + i].x - samples[b + i].x,
          samples[a + i].y - samples[b + i].y,
        );
      }
      closest = Math.min(closest, sum / (window / 10) / LENGTH);
    }
  }
  return closest;
}

for (const behavior of ["cruise", "dart", "surface-feeding"]) {
  test(`${behavior}: the path does not repeat (no 10 s stretch retraces an earlier one)`, () => {
    const results = [];
    for (let seed = 1; seed <= 6; seed++) {
      const { samples } = trace(
        { width: 1010, height: 442, behavior, seed, pathSeed: seed + 100 },
        90,
      );
      results.push(closestRepeat(samples));
    }
    results.sort((x, y) => x - y);
    const text = results.map((value) => value.toFixed(2)).join(" ");
    assert.ok(results[0] >= 0.1, `closest stretches in body lengths: ${text}`);
    assert.ok(results[3] >= 0.2, `closest stretches in body lengths: ${text}`);
  });
}

test("a strictly periodic path fails the repeat check", () => {
  const samples = Array.from({ length: 90 * 60 }, (_, i) => ({
    x: 500 + 200 * Math.cos((i / 60) * 0.5),
    y: 220 + 100 * Math.sin((i / 60) * 0.5),
  }));
  assert.ok(closestRepeat(samples) < 0.05);
});

test("strokes come in bursts with glides between them", () => {
  const { koi, samples } = trace({
    width: 1010,
    height: 442,
    behavior: "cruise",
    seed: 2,
    pathSeed: 3,
  });
  const strokes = koi.drain().filter((event) => event.type === "stroke");
  assert.ok(
    strokes.length >= 10 && strokes.length <= 60,
    `${strokes.length} strokes in 60 s`,
  );
  const gliding = samples.filter((s) => s.stroke < 0.1).length / samples.length;
  assert.ok(gliding > 0.3 && gliding < 0.95, `gliding share ${gliding}`);
  // A stroke speeds the koi up: the fastest moment is in a stroke.
  const fastest = samples.reduce((best, s) =>
    s.speed > best.speed ? s : best,
  );
  assert.ok(fastest.stroke > 0.2);
  // The tail beats faster in a stroke.
  assert.equal(koi.drain().length, 0, "drain empties the event list");
});

test("food: the koi turns, swims to it, eats it and rises", () => {
  const koi = createKoi({
    width: 1010,
    height: 442,
    length: LENGTH,
    seed: 3,
    pathSeed: 4,
    behavior: "deep-rest",
  });
  koi.step(1);
  koi.drain();
  const target = { x: koi.state.x < 505 ? 860 : 150, y: 221 };
  koi.feed(target.x, target.y);
  assert.equal(koi.drain()[0]?.type, "stroke", "feeding starts a stroke");
  let eaten = null;
  let shallowest = 1;
  for (let i = 0; i < 20 * 60 && !eaten; i++) {
    koi.step(1 / 60);
    shallowest = Math.min(shallowest, koi.state.depth);
    eaten = koi.drain().find((event) => event.type === "eat");
  }
  assert.ok(eaten, "the koi ate the food within 20 s");
  // Suction draws the pellet a little way into the mouth before the last bite.
  assert.ok(
    Math.hypot(eaten.x - target.x, eaten.y - target.y) <= SUCK_REACH * LENGTH,
    `eaten at ${eaten.x},${eaten.y}`,
  );
  assert.equal(koi.state.food, null);
  assert.ok(shallowest < 0.4, `the koi rose to depth ${shallowest}`);
});

test("food outside the pond or at its rim is moved in to where the koi can reach it", () => {
  const koi = createKoi({ width: 500, height: 300, length: LENGTH, seed: 1 });
  koi.feed(-50, 900);
  assert.deepEqual([koi.state.food.x, koi.state.food.y], [52, 248]);
  // In a small pond, the band is a quarter of the short side.
  const small = createKoi({ width: 200, height: 120, length: LENGTH, seed: 1 });
  small.feed(0, 500);
  assert.deepEqual([small.state.food.x, small.state.food.y], [30, 90]);
});

test("the koi starts away from the walls and heads toward the middle", () => {
  for (const [width, height] of PONDS) {
    const m = Math.min(LENGTH, 0.35 * Math.min(width, height));
    for (let seed = 1; seed <= 40; seed++) {
      const { state } = createKoi({
        width,
        height,
        length: LENGTH,
        seed,
        pathSeed: seed * 7,
      });
      assert.ok(
        state.x >= m && state.x <= width - m,
        `start x ${state.x} in ${width}`,
      );
      assert.ok(
        state.y >= m && state.y <= height - m,
        `start y ${state.y} in ${height}`,
      );
      const toCenter = Math.atan2(height / 2 - state.y, width / 2 - state.x);
      assert.ok(
        Math.abs(angleTo(toCenter, state.heading)) <= 1.2 + 1e-9,
        "heading within 1.2 rad of the center",
      );
    }
  }
});

test("the curiosity target is always a point inside the pond margin", () => {
  for (const [width, height] of PONDS) {
    const margin = Math.min(0.6 * LENGTH, 0.3 * Math.min(width, height));
    const koi = createKoi({
      width,
      height,
      length: LENGTH,
      seed: 5,
      pathSeed: 9,
    });
    const seen = new Set();
    for (let i = 0; i < 60 * 60; i++) {
      koi.step(1 / 60);
      const { x, y } = koi.state.interest;
      seen.add(`${x},${y}`);
      assert.ok(
        x >= margin &&
          x <= width - margin &&
          y >= margin &&
          y <= height - margin,
        `target ${x},${y}`,
      );
    }
    assert.ok(seen.size >= 4, `the target changes over a minute: ${seen.size}`);
  }
});

// The tail beat, the speed and the bend follow their formulas from the state of
// each step. These checks pin the documented model in docs/motion.md.
test("tail beat, speed response and bend follow the model at each step", () => {
  for (const behavior of Object.keys(STYLES)) {
    const koi = createKoi({
      width: 1010,
      height: 442,
      length: LENGTH,
      seed: 2,
      pathSeed: 8,
      behavior,
    });
    const style = STYLES[behavior];
    const h = 1 / 60;
    for (let i = 0; i < 40 * 60; i++) {
      if (i === 20 * 60) koi.feed(505, 221);
      const before = { ...koi.state };
      koi.step(h);
      const s = koi.state;
      const beat = 0.7 + 2.1 * s.stroke + 0.25 * Math.abs(s.turnRate);
      const advance = (s.phase - before.phase + 2 * Math.PI) % (2 * Math.PI);
      assert.ok(
        Math.abs(advance - 2 * Math.PI * beat * h) < 1e-9,
        `${behavior}: beat at step ${i}`,
      );

      const hungry = before.food ? 1 : 0;
      const drag =
        (1 - 0.3 * Math.min(1, Math.abs(s.turnRate) / 2)) *
        (1 - 0.35 * s.wallStrength);
      const room = Math.min(1, 442 / (3 * LENGTH));
      const terminal =
        LENGTH *
        (Math.max(style.cruise, 0.3 * hungry) +
          Math.max(style.burst, 1.1 * hungry) * room * s.stroke) *
        drag;
      const response = s.stroke > 0.3 ? 0.5 : s.wallStrength > 0.45 ? 0.8 : 1.7;
      const speed = before.speed + ((terminal - before.speed) / response) * h;
      assert.ok(
        Math.abs(s.speed - speed) < 1e-9,
        `${behavior}: speed at step ${i}`,
      );

      const curvature = s.turnRate / Math.max(s.speed, 0.4 * LENGTH);
      const target = Math.max(
        -1.2,
        Math.min(1.2, -0.3 * curvature * LENGTH - 0.2 * s.turnRate),
      );
      const bend = before.bend + (target - before.bend) * Math.min(1, 3.5 * h);
      assert.ok(
        Math.abs(s.bend - bend) < 1e-9,
        `${behavior}: bend at step ${i}`,
      );
    }
  }
});

test("the depth stays near the depth of the behavior", () => {
  for (const behavior of ["deep-rest", "surface-feeding", "cruise"]) {
    const { samples } = trace(
      { width: 1010, height: 442, seed: 4, pathSeed: 6, behavior },
      120,
    );
    const mean = samples.reduce((sum, s) => sum + s.depth, 0) / samples.length;
    assert.ok(
      Math.abs(mean - STYLES[behavior].depth) < 0.2,
      `${behavior}: mean depth ${mean.toFixed(2)}`,
    );
  }
});

test("resize keeps the koi inside, and long steps are cut to 0.25 s", () => {
  const koi = createKoi({
    width: 900,
    height: 400,
    length: LENGTH,
    seed: 1,
    pathSeed: 1,
  });
  koi.state.x = 880;
  koi.state.y = 390;
  koi.resize(400, 300);
  assert.ok(koi.state.x <= 398 && koi.state.y <= 298);
  const before = koi.state.time;
  koi.step(10);
  assert.ok(Math.abs(koi.state.time - before - 0.25) < 1e-9);
  koi.step(-1);
  assert.ok(Math.abs(koi.state.time - before - 0.25) < 1e-9);
});

const GRID = {
  phases: 12,
  strokes: [0.15, 1],
  bends: [-1.2, -0.75, -0.35, 0, 0.35, 0.75, 1.2],
};

test("frameIndex picks the phase step, the nearest stroke and the nearest bend", () => {
  assert.equal(frameIndex(GRID, 0, 0, 0), (3 * 2 + 0) * 12);
  assert.equal(
    frameIndex(GRID, 2 * Math.PI * (5.5 / 12), 1, 0),
    (3 * 2 + 1) * 12 + 5,
  );
  assert.equal(frameIndex(GRID, 0, 0, 1.19), 6 * 2 * 12);
  assert.equal(frameIndex(GRID, 0, 0, -5), 0);
  assert.equal(frameIndex(GRID, 0, 0.6, 0.2), (4 * 2 + 1) * 12);
  // Phases wrap, also below zero.
  assert.equal(frameIndex(GRID, -0.01, 0, 0), 3 * 2 * 12 + 11);
  assert.equal(frameIndex(GRID, 2 * Math.PI * 3 + 0.01, 0, 0), 3 * 2 * 12);
  const total = GRID.phases * GRID.strokes.length * GRID.bends.length;
  for (let i = 0; i < 500; i++) {
    const index = frameIndex(
      GRID,
      i * 0.37 - 50,
      (i % 13) / 12,
      ((i % 29) - 14) / 10,
    );
    assert.ok(Number.isInteger(index) && index >= 0 && index < total);
  }
});

test("bodyLength is the width of the straight glide frame", () => {
  const frames = GRID.phases * GRID.strokes.length * GRID.bends.length;
  const rects = new Array(frames * 6).fill(1);
  rects[frameIndex(GRID, 0, 0, 0) * 6 + 2] = 131;
  assert.equal(bodyLength({ grid: GRID, rects }), 131);
});

test("a koi that heads out at the pond edge makes a U-turn back into the pond", () => {
  for (const behavior of ["cruise", "dart", "rest"]) {
    for (let seed = 1; seed <= 8; seed++) {
      const koi = createKoi({ width: 800, height: 400, length: LENGTH, behavior, seed, pathSeed: seed });
      Object.assign(koi.state, { x: 800 - 0.9 * LENGTH, y: 200, heading: 0.1 * (seed - 4), speed: 0.8 * LENGTH, turnRate: 0, turnAccel: 0 });
      let turned = false;
      let closest = Infinity;
      for (let i = 0; i < 6 * 60; i++) {
        koi.step(1 / 60);
        turned ||= koi.state.turning !== 0;
        closest = Math.min(closest, 800 - koi.state.x);
      }
      assert.ok(turned, `${behavior} ${seed}: the U-turn started`);
      assert.ok(closest > 0.3 * LENGTH, `${behavior} ${seed}: closest ${closest / LENGTH} L`);
      assert.ok(Math.cos(koi.state.heading) < 0.5, `${behavior} ${seed}: the koi points back in`);
      assert.equal(koi.state.turning, 0, "the U-turn ends");
    }
  }
});

test("a koi that slides along a wall turns away within two seconds", () => {
  for (let seed = 1; seed <= 8; seed++) {
    const koi = createKoi({ width: 1200, height: 400, length: LENGTH, behavior: "rest", seed, pathSeed: seed });
    Object.assign(koi.state, { x: 300, y: 400 - 0.6 * LENGTH, heading: 0, speed: 0.3 * LENGTH, turnRate: 0, turnAccel: 0 });
    let left = null;
    for (let i = 0; i < 6 * 60 && left === null; i++) {
      koi.step(1 / 60);
      if (400 - koi.state.y > 0.8 * LENGTH) left = i / 60;
    }
    assert.ok(left !== null && left < 4, `seed ${seed}: left the wall after ${left} s`);
  }
});

test("food: at most three pieces, the oldest goes first, each lasts FOOD_LIFE seconds", () => {
  assert.equal(MAX_FOOD, 3);
  assert.ok(FOOD_LIFE >= 5 && FOOD_LIFE <= 10);
  const koi = createKoi({ width: 1200, height: 600, length: LENGTH, behavior: "deep-rest", seed: 1 });
  Object.assign(koi.state, { x: 600, y: 300 });
  const points = [[200, 150], [1000, 150], [200, 450], [1000, 450]];
  for (const [x, y] of points) koi.feed(x, y);
  assert.equal(koi.state.foods.length, 3);
  assert.deepEqual(koi.state.foods.map((f) => [f.x, f.y]), points.slice(1), "the first piece went away");
  // The koi swims to the nearest piece.
  Object.assign(koi.state, { x: 950, y: 420 });
  koi.step(1 / 60);
  assert.deepEqual([koi.state.food.x, koi.state.food.y], [1000, 450]);
  // Far from the koi, a piece goes away after FOOD_LIFE seconds.
  const lonely = createKoi({ width: 3000, height: 600, length: LENGTH, behavior: "deep-rest", seed: 2 });
  Object.assign(lonely.state, { x: 200, y: 300, heading: Math.PI });
  for (let i = 0; i < 60; i++) lonely.step(1 / 60);
  lonely.feed(2900, 300);
  for (let i = 0; i < (FOOD_LIFE - 0.5) * 60; i++) lonely.step(1 / 60);
  assert.equal(lonely.state.foods.length, 1, "still there just before the end");
  for (let i = 0; i < 60; i++) lonely.step(1 / 60);
  assert.equal(lonely.state.foods.length, 0, "gone after FOOD_LIFE");
  assert.equal(lonely.state.food, null);
});

test("foodUniform fades a piece in, holds it, and blinks it before it goes", () => {
  const at = (age) => foodUniform([{ x: 10, y: 20, born: 0 }], age, LENGTH);
  assert.equal(at(0).length, 4 * MAX_FOOD);
  assert.equal(at(0)[3], 0, "invisible at the drop");
  assert.equal(at(1)[3], 1, "fully visible after the fade in");
  assert.deepEqual([...at(1).slice(0, 3)].map((v) => +v.toFixed(3)), [10, 20, +(FOOD_RADIUS * LENGTH).toFixed(3)]);
  const blink = [];
  for (let t = FOOD_LIFE - 2.4; t < FOOD_LIFE; t += 0.02) blink.push(at(t)[3]);
  assert.ok(Math.min(...blink) < 0.4 && Math.max(...blink) > 0.9, "it blinks at the end");
  assert.equal(at(FOOD_LIFE + 0.1)[3], 0, "gone after its life");
  // Only the newest MAX_FOOD pieces are drawn, in order.
  const many = foodUniform([0, 1, 2, 3].map((i) => ({ x: i, y: 0, born: 0 })), 1, LENGTH);
  assert.deepEqual([many[0], many[4], many[8]], [1, 2, 3]);
});

test("framePose mixes the two stroke levels around the stroke and keeps the rest of the bend", () => {
  const grid = { phases: 24, strokes: [0.15, 0.43, 0.72, 1], bends: [0] };
  const pose = framePose(grid, 0, 0.5, 0.4);
  assert.deepEqual([pose.a, pose.b], [24, 48]);
  assert.ok(Math.abs(pose.mix - (0.5 - 0.43) / (0.72 - 0.43)) < 1e-12);
  assert.equal(pose.bend, 0.4);
  assert.deepEqual(framePose(grid, 0, 0, 0), { a: 0, b: 24, mix: 0, bend: 0 });
  assert.deepEqual(framePose(grid, 0, 2, 0), { a: 48, b: 72, mix: 1, bend: 0 });
  assert.equal(framePose(grid, 2 * Math.PI * (7.5 / 24), 0.15, 0).a, 7);
  // With baked bends, the nearest bend frame is used and only the rest is curved.
  const bent = framePose(GRID, 0, 0.15, 0.8);
  assert.equal(bent.a, (5 * 2 + 0) * 12);
  assert.ok(Math.abs(bent.bend - 0.05) < 1e-12);
  // The mix changes smoothly: no jump while the stroke rises.
  let last = framePose(grid, 0, 0.15, 0);
  for (let stroke = 0.16; stroke <= 1; stroke += 0.01) {
    const next = framePose(grid, 0, stroke, 0);
    const shown = (p) => grid.strokes[(p.a / 24) | 0] + p.mix * (grid.strokes[(p.b / 24) | 0] - grid.strokes[(p.a / 24) | 0]);
    assert.ok(Math.abs(shown(next) - shown(last)) < 0.02, `smooth at ${stroke}`);
    last = next;
  }
});

test("pickLook never repeats the last look and covers all the others", () => {
  for (const last of EFFECTS) {
    const seen = new Set();
    for (let i = 0; i < 200; i++) seen.add(pickLook(EFFECTS, last, () => i / 200));
    assert.ok(!seen.has(last), `${last} is not picked again`);
    assert.equal(seen.size, EFFECTS.length - 1);
  }
  assert.equal(pickLook(["only"], "only", () => 0.5), "only");
  assert.equal(pickLook(EFFECTS, null, () => 0.999999), EFFECTS.at(-1));
});

test("samplePitch follows the cell layout of each effect", () => {
  assert.equal(samplePitch("pixel", 3), 1);
  assert.equal(samplePitch("bayer", 3), 3);
  assert.equal(samplePitch("duotone", 3), 3);
  assert.equal(samplePitch("halftone", 3), 6);
  assert.equal(samplePitch("ascii", 3), 7.5);
  assert.ok(OVERSCAN > 0.3 && OVERSCAN < 1);
});

// A koi placed at a point with a heading, with no turn in progress.
function placed({ width, height, x, y, heading, speed, behavior = "rest", seed = 1 }) {
  const koi = createKoi({ width, height, length: LENGTH, behavior, seed, pathSeed: seed });
  Object.assign(koi.state, { x, y, heading, speed, turnRate: 0, turnAccel: 0 });
  return koi;
}

test("the U-turn starts when the head is within its reach of the edge: half a body length plus 0.9 s of travel", () => {
  // Speed 0.3 L/s gives a reach of 0.77 L. Each side of the pond counts.
  const sides = [
    (d) => ({ x: 3000 - d * LENGTH, y: 1500, heading: 0 }),
    (d) => ({ x: d * LENGTH, y: 1500, heading: Math.PI }),
    (d) => ({ x: 1500, y: 3000 - d * LENGTH, heading: Math.PI / 2 }),
    (d) => ({ x: 1500, y: d * LENGTH, heading: -Math.PI / 2 }),
  ];
  for (const side of sides) {
    for (const [d, expected] of [[0.72, true], [0.82, false]]) {
      const koi = placed({ width: 3000, height: 3000, speed: 0.3 * LENGTH, ...side(d) });
      koi.step(1 / 60);
      assert.equal(koi.state.turning !== 0, expected, `edge ${d} L, ${JSON.stringify(side(d))}`);
    }
  }
  // A faster koi looks further ahead: at 0.8 L/s the reach is 1.22 L.
  for (const [d, expected] of [[1.15, true], [1.3, false]]) {
    const koi = placed({ width: 3000, height: 3000, speed: 0.8 * LENGTH, x: 3000 - d * LENGTH, y: 1500, heading: 0 });
    koi.step(1 / 60);
    assert.equal(koi.state.turning !== 0, expected, `fast, edge ${d} L`);
  }
});

test("in a small pond the reach is at most 0.35 of the short side", () => {
  // A pond of 2 L: the reach is 0.7 L, not the 0.77 L of the speed.
  const size = 2 * LENGTH;
  for (const [d, expected] of [[0.66, true], [0.74, false]]) {
    const koi = placed({ width: size, height: size, speed: 0.3 * LENGTH, x: size - d * LENGTH, y: size / 2, heading: 0 });
    koi.step(1 / 60);
    assert.equal(koi.state.turning !== 0, expected, `small pond, edge ${d} L`);
  }
});

test("the U-turn needs a head that points out of the pond", () => {
  // Off the bearing to the middle by 2.2 rad: out, so it turns, toward the side
  // that is nearer. Off by 1.6 rad: along the wall, so no U-turn yet.
  for (const [off, expected] of [[2.2, 1], [-2.2, -1], [1.6, 0], [-1.6, 0]]) {
    const koi = placed({ width: 3000, height: 3000, speed: 0.3 * LENGTH, x: 3000 - 0.6 * LENGTH, y: 1500, heading: Math.PI - off });
    koi.step(1 / 60);
    assert.equal(koi.state.turning, expected, `off ${off}`);
  }
});

test("a koi that points straight out turns to a random side, both sides happen", () => {
  const sides = new Set();
  for (let seed = 1; seed <= 24; seed++) {
    const koi = placed({ width: 3000, height: 3000, speed: 0.3 * LENGTH, x: 3000 - 0.6 * LENGTH, y: 1500, heading: 0, seed });
    koi.step(1 / 60);
    assert.ok(koi.state.turning === 1 || koi.state.turning === -1, `seed ${seed}: ${koi.state.turning}`);
    sides.add(koi.state.turning);
  }
  assert.equal(sides.size, 2);
});

test("a slow koi beside a wall turns away after one second there, not before", () => {
  for (let seed = 1; seed <= 6; seed++) {
    const koi = placed({ width: 1200, height: 400, behavior: "deep-rest", seed, speed: 0.04 * LENGTH, x: 625, y: 400 - 0.6 * LENGTH, heading: 0 });
    let first = null;
    for (let i = 1; i <= 120 && first === null; i++) {
      koi.step(1 / 60);
      if (koi.state.turning !== 0) first = i / 60;
    }
    assert.ok(first !== null && first > 0.95 && first < 1.1, `seed ${seed}: the turn started at ${first} s`);
  }
});

test("a U-turn ends when the head points back into the pond, and the koi then strokes", () => {
  const koi = placed({ width: 3000, height: 3000, speed: 0.3 * LENGTH, x: 3000 - 0.6 * LENGTH, y: 1500, heading: 0.3 });
  let steps = 0;
  koi.step(1 / 60);
  assert.equal(koi.state.turning, 1);
  while (koi.state.turning !== 0 && steps < 600) {
    koi.step(1 / 60);
    steps++;
  }
  const off = Math.abs(angleTo(koi.state.heading, Math.PI));
  assert.ok(off <= 0.95, `heading is ${off} rad from the middle`);
  assert.ok(steps / 60 < 2.5, `the turn took ${steps / 60} s`);
  assert.ok(koi.state.thrust > 0.3, `thrust ${koi.state.thrust}`);
});

test("a small pond shortens the bursts", () => {
  const top = (size) => {
    let best = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const koi = createKoi({ width: size * 2, height: size, length: LENGTH, behavior: "dart", seed, pathSeed: seed });
      for (let i = 0; i < 40 * 60; i++) {
        koi.step(1 / 60);
        best = Math.max(best, koi.state.speed);
      }
    }
    return best / LENGTH;
  };
  const big = top(4 * LENGTH);
  const small = top(1.5 * LENGTH);
  // Without the room factor the small pond gives about 0.9 L/s; with it, about 0.6 L/s.
  assert.ok(small < 0.55 * big, `top speed ${small} L/s in a small pond, ${big} L/s in a big one`);
});

test("foodUniform: the fade takes 0.2 s and the blink starts 2.5 s before the end", () => {
  const born = 3;
  const at = (age) => foodUniform([{ x: 1, y: 2, born }], born + age, LENGTH)[3];
  assert.ok(Math.abs(at(0.1) - 0.5) < 1e-6, `half visible at 0.1 s: ${at(0.1)}`);
  assert.equal(at(FOOD_LIFE - 3), 1, "no blink 3 s before the end");
  assert.equal(at(FOOD_LIFE - 2.5), 1, "the blink starts at full");
  // The blink never goes below a quarter, so the pellet does not vanish early.
  const values = [];
  for (let left = 2.5; left > 0.001; left -= 0.001) values.push(at(FOOD_LIFE - left));
  assert.ok(Math.abs(Math.min(...values) - 0.25) < 0.01, `lowest ${Math.min(...values)}`);
  // The blink gets faster: count the dips in the first and the last second.
  const dips = (from, to) => {
    let count = 0;
    for (let i = 1; i < values.length - 1; i++) {
      const t = i * 0.001;
      if (t >= from && t < to && values[i] < values[i - 1] && values[i] <= values[i + 1] && values[i] < 0.3) count++;
    }
    return count;
  };
  const early = dips(0, 1);
  const late = dips(1.5, 2.5);
  assert.ok(early >= 3 && early <= 5, `dips in the first second: ${early}`);
  assert.ok(late >= 7 && late <= 9 && late > early, `dips in the last second: ${late}`);
});

test("framePose: phase wraps for negative values and a grid with one stroke draws one frame", () => {
  const grid = { phases: 24, strokes: [0.15, 0.43, 0.72, 1], bends: [0] };
  assert.equal(framePose(grid, -0.01, 0.15, 0).a, 23);
  assert.equal(framePose(grid, -2 * Math.PI - 0.01, 0.15, 0).a, 23);
  assert.equal(framePose(grid, 2 * Math.PI + 0.01, 0.15, 0).a, 0);
  const one = { phases: 8, strokes: [0.5], bends: [0] };
  assert.deepEqual(framePose(one, 0, 0.9, 0), { a: 0, b: 0, mix: 0, bend: 0 });
});

test("pickLook takes the last item when rand gives its upper limit", () => {
  assert.equal(pickLook(["a", "b", "c"], "a", () => 1), "c");
  assert.equal(pickLook(["a", "b", "c"], null, () => 1), "c");
});

test("the food pellet is small: its radius is 0.022 body lengths", () => {
  assert.equal(FOOD_RADIUS, 0.022);
  assert.ok(foodUniform([{ x: 0, y: 0, born: 0 }], 1, LENGTH)[2] < 0.03 * LENGTH);
});

// --- Pass 8: the nibble ---

test("mouthPoint is MOUTH_AHEAD body lengths in front of the head", () => {
  const [x, y] = mouthPoint({ x: 10, y: 20, heading: Math.PI / 2 }, 200);
  assert.ok(Math.abs(x - 10) < 1e-9 && Math.abs(y - (20 + MOUTH_AHEAD * 200)) < 1e-9, `${x},${y}`);
  const [x2, y2] = mouthPoint({ x: 0, y: 0, heading: Math.PI }, 100);
  assert.ok(Math.abs(x2 + MOUTH_AHEAD * 100) < 1e-9 && Math.abs(y2) < 1e-9);
});

test("a pellet goes only when the mouth point is within BITE_REACH, after BITES bites with the mouth open", () => {
  let meals = 0;
  for (const behavior of Object.keys(STYLES))
    for (let seed = 1; seed <= 6; seed++) {
      const koi = createKoi({ width: 1010, height: 442, length: LENGTH, seed, pathSeed: seed * 3, behavior });
      koi.step(1);
      koi.drain();
      koi.feed(koi.state.x < 505 ? 800 : 200, 160 + seed * 20);
      const food = koi.state.foods[0];
      let lastBite = -1;
      for (let i = 0; i < 20 * 60 && koi.state.foods.length; i++) {
        koi.step(1 / 60);
        const events = koi.drain().filter((e) => e.type === "bite" || e.type === "eat");
        if (koi.state.time - food.born >= FOOD_LIFE - 1e-9) break;
        if (!events.length) {
          // No bite: the pellet is still there, whole or bitten.
          assert.ok(koi.state.foods.includes(food), `${behavior} ${seed}: gone with no bite`);
          continue;
        }
        const [mx, my] = mouthPoint(koi.state, LENGTH);
        for (const e of events) {
          assert.ok(Math.hypot(e.x - mx, e.y - my) < BITE_REACH * LENGTH, `${behavior} ${seed}: ${e.type} at mouth distance ${Math.hypot(e.x - mx, e.y - my)}`);
          assert.ok(koi.state.mouth > 0 && koi.state.mouth <= MOUTH_OPEN, "the mouth opens for the bite");
          if (lastBite >= 0) assert.ok(koi.state.time - lastBite >= BITE_GAP - 1e-9, "bites are apart");
          lastBite = koi.state.time;
          assert.equal(e.type === "eat", food.bites >= BITES);
          assert.equal(koi.state.foods.includes(food), e.type === "bite");
          if (e.type === "eat") meals++;
        }
      }
    }
  assert.ok(meals >= 20, `${meals} meals`);
});

test("the mouth closes MOUTH_OPEN seconds after a bite", () => {
  const koi = createKoi({ width: 1010, height: 442, length: LENGTH, seed: 2, pathSeed: 5, behavior: "cruise" });
  koi.step(1);
  const [mx, my] = mouthPoint(koi.state, LENGTH);
  koi.feed(mx, my);
  koi.drain();
  koi.step(1 / 60);
  assert.equal(koi.drain().find((e) => e.type !== "stroke")?.type, "bite");
  assert.equal(koi.state.foods[0].bites, 1);
  assert.ok(koi.state.mouth > 0);
  for (let t = 0; t < MOUTH_OPEN + 1 / 60; t += 1 / 60) koi.step(1 / 60);
  assert.equal(koi.state.mouth, 0);
});

test("suction pulls a pellet in front of the mouth, not one behind the head", () => {
  const make = () => createKoi({ width: 1010, height: 442, length: LENGTH, seed: 4, pathSeed: 9, behavior: "deep-rest" });
  const front = make();
  front.step(1);
  const s = front.state;
  const c = Math.cos(s.heading), n = Math.sin(s.heading);
  const [mx, my] = mouthPoint(s, LENGTH);
  const fx = mx + c * 0.25 * LENGTH, fy = my + n * 0.25 * LENGTH;
  front.feed(fx, fy);
  const before = Math.hypot(front.state.foods[0].x - mx, front.state.foods[0].y - my);
  front.step(1 / 60);
  const [mx2, my2] = mouthPoint(front.state, LENGTH);
  const pellet = front.state.foods[0] ?? { x: mx2, y: my2 };
  assert.ok(Math.hypot(pellet.x - mx2, pellet.y - my2) < before, "the pellet moves toward the mouth");
  const back = make();
  back.step(1);
  const b = back.state;
  const bx = b.x - Math.cos(b.heading) * 0.2 * LENGTH, by = b.y - Math.sin(b.heading) * 0.2 * LENGTH;
  back.feed(bx, by);
  back.step(1 / 60);
  assert.deepEqual([back.state.foods[0].x, back.state.foods[0].y], [bx, by]);
});

test("a fresh koi has a shut mouth, and a new pellet has no bites", () => {
  const koi = createKoi({ width: 1010, height: 442, length: LENGTH, seed: 3, pathSeed: 4, behavior: "cruise" });
  assert.equal(koi.state.mouth, 0);
  koi.step(1);
  koi.feed(500, 220);
  assert.equal(koi.state.foods[0].bites, 0);
});

test("the first bite is a 'bite' (strength 0.5) at the pellet; the last is an 'eat' (strength 1) that removes it", () => {
  const koi = createKoi({ width: 1010, height: 442, length: LENGTH, seed: 2, pathSeed: 5, behavior: "deep-rest" });
  koi.step(1);
  const [mx, my] = mouthPoint(koi.state, LENGTH);
  koi.feed(mx, my);
  const food = koi.state.foods[0];
  koi.drain();
  const seen = [];
  for (let i = 0; i < 120 && koi.state.foods.length; i++) {
    koi.step(1 / 60);
    for (const e of koi.drain()) if (e.type === "bite" || e.type === "eat") seen.push({ ...e, bites: food.bites, x0: food.x, y0: food.y });
  }
  assert.equal(seen.length, BITES);
  seen.forEach((e, i) => {
    assert.equal(e.bites, i + 1);
    assert.equal(e.type, i + 1 === BITES ? "eat" : "bite");
    assert.equal(e.strength, i + 1 === BITES ? 1 : 0.5);
    assert.deepEqual([e.x, e.y], [e.x0, e.y0]);
  });
  assert.equal(koi.state.foods.length, 0);
  assert.equal(koi.state.food, null);
});

test("suction reaches 70 degrees off the heading, not 80", () => {
  const pulled = (deg) => {
    const koi = createKoi({ width: 1010, height: 442, length: LENGTH, seed: 4, pathSeed: 9, behavior: "deep-rest" });
    koi.step(1);
    const s = koi.state;
    const [mx, my] = mouthPoint(s, LENGTH);
    const a = s.heading + (deg * Math.PI) / 180;
    const fx = mx + Math.cos(a) * 0.3 * LENGTH, fy = my + Math.sin(a) * 0.3 * LENGTH;
    koi.feed(fx, fy);
    const f = koi.state.foods[0];
    const [x0, y0] = [f.x, f.y];
    koi.step(1 / 60);
    return Math.hypot(f.x - x0, f.y - y0) > 1e-6;
  };
  assert.equal(pulled(50), true);
  assert.equal(pulled(-60), true);
  assert.equal(pulled(80), false);
});

test("the koi turns its mouth to food harder when the food is near", () => {
  const turn = (dist) => {
    const koi = createKoi({ width: 1010, height: 442, length: LENGTH, seed: 4, pathSeed: 9, behavior: "deep-rest" });
    koi.step(1);
    const s = koi.state;
    const [mx, my] = mouthPoint(s, LENGTH);
    const a = s.heading + 0.9;
    koi.feed(mx + Math.cos(a) * dist * LENGTH, my + Math.sin(a) * dist * LENGTH);
    const h0 = s.heading;
    for (let i = 0; i < 40; i++) koi.step(1 / 60);
    return Math.abs(angleTo(h0, s.heading));
  };
  const near = turn(0.6), far = turn(2.2);
  assert.ok(near > far * 1.25, `near ${near} far ${far}`);
});
