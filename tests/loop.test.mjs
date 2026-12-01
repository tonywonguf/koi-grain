// Unit tests for the looping path of the profile animation (web/koi-loop.js).
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyLook, loopPath, seeded } from "../web/koi-loop.js";

const TAU = 2 * Math.PI;
// The view of the profile render: 720 x 315 css px, less the overscan, in pond px.
const VIEW = { width: 980, height: 412, length: 122 };
const SEEDS = Array.from({ length: 24 }, (_, i) => 20400 + i * 7);
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
// The same options give the same path, so the tests make each path one time.
const made = new Map();
const path = (seed, more = {}) => {
  const key = JSON.stringify([seed, more]);
  if (!made.has(key))
    made.set(
      key,
      loopPath({ ...VIEW, seed, depth: 0.3, margin: 0.75, ...more }),
    );
  return made.get(key);
};

test("seeded gives the same numbers for the same seed, in [0, 1)", () => {
  const a = seeded(9);
  const b = seeded(9);
  const c = seeded(10);
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  for (let i = 0; i < 1000; i++) {
    const v = a();
    assert.ok(v >= 0 && v < 1);
  }
});

test("each seed finds a path, with a period of 7 to 18 s and whole beats", () => {
  for (const seed of SEEDS) {
    const p = path(seed);
    assert.ok(p.period >= 7 && p.period <= 18, `seed ${seed}: ${p.period}`);
    assert.ok(Number.isInteger(p.beats) && p.beats >= 1);
  }
});

test("the pose at the end of the period is the pose at the start", () => {
  for (const seed of SEEDS) {
    const p = path(seed);
    const a = p.at(0);
    const b = p.at(p.period);
    const c = p.at(p.period - 1e-9);
    for (const end of [b, c]) {
      assert.ok(Math.abs(a.x - end.x) < 0.01, `seed ${seed} x`);
      assert.ok(Math.abs(a.y - end.y) < 0.01, `seed ${seed} y`);
      assert.ok(Math.abs(turn(a.heading, end.heading)) < 1e-3);
      assert.ok(Math.abs(turn(a.phase, end.phase)) < 1e-3);
      assert.ok(Math.abs(a.bend - end.bend) < 1e-3);
      assert.ok(Math.abs(a.depth - end.depth) < 1e-3);
      assert.ok(Math.abs(a.stroke - end.stroke) < 1e-3);
    }
    // Negative times and later periods give the same poses.
    const back = p.at(-p.period + 1.5);
    for (const [key, value] of Object.entries(p.at(1.5)))
      assert.ok(Math.abs(back[key] - value) < 1e-6, `seed ${seed} ${key}`);
    const later = p.at(3 * p.period + 1.5);
    assert.ok(Math.abs(later.x - p.at(1.5).x) < 1e-6);
  }
});

test("the koi moves smoothly: small steps between frames at 12 fps", () => {
  const dt = 1 / 12;
  for (const seed of SEEDS) {
    const p = path(seed);
    let last = p.at(0);
    for (let t = dt; t <= p.period + 1e-9; t += dt) {
      const now = p.at(t);
      const step = Math.hypot(now.x - last.x, now.y - last.y);
      assert.ok(step < 0.25 * VIEW.length, `seed ${seed} step ${step}`);
      assert.ok(Math.abs(turn(last.heading, now.heading)) < 0.35);
      assert.ok(Math.abs(now.bend - last.bend) < 0.3);
      last = now;
    }
  }
});

test("the heading follows the direction of travel", () => {
  for (const seed of SEEDS.slice(0, 6)) {
    const p = path(seed);
    for (let t = 0; t < p.period; t += 0.5) {
      const a = p.at(t);
      const b = p.at(t + 0.02);
      const travel = Math.atan2(b.y - a.y, b.x - a.x);
      assert.ok(Math.abs(turn(a.heading, travel)) < 0.1, `seed ${seed} t ${t}`);
    }
  }
});

test("the head stays inside the margin, and the path uses the view", () => {
  for (const seed of SEEDS) {
    const p = path(seed);
    const m = 0.75 * VIEW.length - 1;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let t = 0; t < p.period; t += 0.05) {
      const { x, y } = p.at(t);
      assert.ok(x >= m && x <= VIEW.width - m, `seed ${seed} x ${x}`);
      assert.ok(y >= m && y <= VIEW.height - m, `seed ${seed} y ${y}`);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
    // The path covers at least half of the width inside the margin.
    assert.ok(maxX - minX > 0.5 * (VIEW.width - 2 * m) - 2);
  }
});

test("the koi never stops, turns gently, and bursts and coasts", () => {
  for (const seed of SEEDS) {
    const p = path(seed);
    let minSpeed = Infinity;
    let maxSpeed = 0;
    let minStroke = 1;
    let maxStroke = 0;
    let sum = 0;
    let n = 0;
    for (let t = 0; t < p.period; t += 0.05) {
      const pose = p.at(t);
      minSpeed = Math.min(minSpeed, pose.speed);
      maxSpeed = Math.max(maxSpeed, pose.speed);
      minStroke = Math.min(minStroke, pose.stroke);
      maxStroke = Math.max(maxStroke, pose.stroke);
      assert.ok(Math.abs(pose.bend) <= 1.2);
      assert.ok(pose.depth >= 0 && pose.depth <= 1);
      assert.ok(Math.abs(pose.turnRate / pose.speed) * VIEW.length < 4.6);
      sum += pose.speed;
      n++;
    }
    assert.ok(minSpeed >= 0.12 * VIEW.length - 1e-6);
    assert.ok(maxSpeed > 1.2 * minSpeed, `seed ${seed} has no rhythm`);
    assert.ok(minStroke < 0.02 && maxStroke > 0.98);
    // The mean speed is near 0.65 body lengths each second.
    const mean = sum / n / VIEW.length;
    assert.ok(mean > 0.45 && mean < 0.85, `seed ${seed} mean ${mean}`);
  }
});

test("the tail makes the given number of beats in one period", () => {
  for (const seed of SEEDS.slice(0, 8)) {
    const p = path(seed);
    let turns = 0;
    let last = p.at(0).phase;
    const dt = p.period / 4000;
    for (let t = dt; t <= p.period + 1e-9; t += dt) {
      const phase = p.at(t).phase;
      const d = turn(last, phase);
      assert.ok(d >= -1e-9, `seed ${seed}: the tail beats backward`);
      turns += d;
      last = phase;
    }
    assert.ok(Math.abs(turns / TAU - p.beats) < 0.01, `seed ${seed}`);
  }
});

test("the same seed gives the same path, and other seeds give other paths", () => {
  const a = loopPath({ ...VIEW, seed: 7 });
  const b = loopPath({ ...VIEW, seed: 7 });
  const c = loopPath({ ...VIEW, seed: 8 });
  assert.notEqual(a, b);
  assert.equal(a.period, b.period);
  assert.deepEqual(a.at(3.3), b.at(3.3));
  assert.notDeepEqual(a.at(3.3), c.at(3.3));
});

test("the depth stays near the given depth", () => {
  const p = path(11, { depth: 0.5 });
  for (let t = 0; t < p.period; t += 0.25) {
    const { depth } = p.at(t);
    assert.ok(depth >= 0.5 - 0.12 - 1e-9 && depth <= 0.5 + 0.12 + 1e-9);
  }
  const deep = path(11, { depth: 0.97 });
  for (let t = 0; t < deep.period; t += 0.25) assert.ok(deep.at(t).depth <= 1);
  const top = path(11, { depth: 0.02 });
  for (let t = 0; t < top.period; t += 0.25) assert.ok(top.at(t).depth >= 0);
});

test("a view that is too small gives an error with the reasons", () => {
  assert.throws(
    () => loopPath({ width: 100, height: 60, length: 122 }),
    /no smooth path fits this view .*no room/,
  );
  assert.throws(
    () => loopPath({ width: 6000, height: 6000, length: 20 }),
    /period/,
  );
});

test("dailyLook changes the effect each day and the body in steps of five", () => {
  const effects = ["a", "b", "c", "d", "e"];
  const bodies = ["k0", "k1", "k2", "k3", "k4", "k5", "k6"];
  const day = (d) => dailyLook(d, effects, bodies);
  const first = day("2026-11-28");
  assert.equal(first.seed, Date.parse("2026-11-28T00:00:00Z") / 86400000);
  assert.equal(first.effect, effects[first.seed % 5]);
  assert.equal(first.body, bodies[(first.seed * 5) % 7]);
  const next = day("2026-11-29");
  assert.equal(next.seed, first.seed + 1);
  assert.equal(next.effect, effects[(first.seed + 1) % 5]);
  assert.equal(next.body, bodies[((first.seed + 1) * 5) % 7]);
  // Five days in a row show the five effects.
  const week = [
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2026-12-04",
    "2026-12-05",
  ];
  assert.deepEqual(new Set(week.map((d) => day(d).effect)).size, 5);
  // Seven days in a row show the seven bodies.
  const seven = [...week, "2026-12-06", "2026-12-07"];
  assert.equal(new Set(seven.map((d) => day(d).body)).size, 7);
  // Days before 1970 also give a valid look.
  const old = day("1969-12-30");
  assert.equal(old.seed, -2);
  assert.equal(old.effect, "d");
  assert.equal(old.body, "k4");
});

test("the speed is the real speed along the path", () => {
  for (const seed of SEEDS) {
    const p = path(seed);
    const h = 1e-3;
    for (let t = 0.1; t < p.period; t += p.period / 37) {
      const a = p.at(t - h);
      const b = p.at(t + h);
      const real = Math.hypot(b.x - a.x, b.y - a.y) / (2 * h);
      const { speed } = p.at(t);
      assert.ok(
        Math.abs(real - speed) < 0.02 * speed + 0.5,
        `seed ${seed} t ${t}: ${real} ${speed}`,
      );
    }
  }
});

test("the defaults: seed 1, a margin of 0.55 lengths and a depth of 0.35", () => {
  const plain = loopPath(VIEW);
  const one = loopPath({ ...VIEW, seed: 1 });
  assert.equal(plain.period, one.period);
  assert.deepEqual(plain.at(2), one.at(2));
  const m = 0.55 * VIEW.length - 1;
  let near = Infinity;
  for (let t = 0; t < plain.period; t += 0.05) {
    const { x, y, depth } = plain.at(t);
    assert.ok(x >= m && x <= VIEW.width - m && y >= m && y <= VIEW.height - m);
    assert.ok(depth >= 0.35 - 0.12 - 1e-9 && depth <= 0.35 + 0.12 + 1e-9);
    near = Math.min(near, y - m, VIEW.height - m - y);
  }
  // The path uses most of the height: a margin of 0.75 is not the default.
  assert.ok(
    near < 0.2 * VIEW.length,
    `the path stays ${near} px from the margin`,
  );
});

test("many seeds: the path stays inside the margin at random places", () => {
  let left = 0;
  let right = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const p = path(seed);
    const m = 0.75 * VIEW.length;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let t = 0; t < p.period; t += 0.1) {
      const { x, y } = p.at(t);
      assert.ok(x >= m - 1 && x <= VIEW.width - m + 1, `seed ${seed} x ${x}`);
      assert.ok(y >= m - 1 && y <= VIEW.height - m + 1, `seed ${seed} y ${y}`);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
    if (minX < m + 20) left++;
    if (maxX > VIEW.width - m - 20) right++;
  }
  // Some paths touch the left margin and some touch the right margin.
  assert.ok(left >= 5 && right >= 5, `left ${left} right ${right}`);
});

test("the error counts the reason of each try", () => {
  // The height has no room, the width has room.
  assert.throws(
    () => loopPath({ width: 2000, height: 150, length: 122, margin: 0.75 }),
    (error) => error.message.endsWith('{"no room":400}'),
  );
  assert.throws(
    () => loopPath({ width: 150, height: 2000, length: 122, margin: 0.75 }),
    (error) => error.message.endsWith('{"no room":400}'),
  );
});

test("dailyLook refuses a bad date", () => {
  assert.throws(() => dailyLook("tomorrow", ["a"], ["b"]), /bad date tomorrow/);
});
