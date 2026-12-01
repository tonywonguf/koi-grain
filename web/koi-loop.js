// A koi path that comes back to its start after one period, for a looping
// animation such as the image on a GitHub profile. The live page does not use it.
//
// The path is a sum of sines with whole-number frequencies, so the position, the
// heading and the turn rate are periodic. A periodic time warp gives the speed a
// burst-and-coast rhythm. The tail beat makes a whole number of beats in each
// period, so the tail is also periodic. The bend and the tail-beat rate use the
// same formulas as koi-motion.js.

const TAU = 2 * Math.PI;
const SAMPLES = 2400;

/** A small seeded random generator (mulberry32). */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Make a looping path in a view of `width` x `height` pond px for a koi of
 * `length` px. The head stays `margin` body lengths inside the view.
 * Returns { period, beats, at(t) }, where at(t) gives the pose at time t:
 * { x, y, heading, speed, turnRate, stroke, bend, phase, depth }.
 */
export function loopPath({
  width,
  height,
  length,
  seed = 1,
  margin = 0.55,
  meanSpeed = 0.65,
  depth = 0.35,
}) {
  const rand = seeded(seed);
  const reasons = {};
  for (let attempt = 0; attempt < 400; attempt++) {
    const path = candidate(
      rand,
      width,
      height,
      length,
      margin,
      meanSpeed,
      depth,
      // The limit on the tightest turn (in 1 / body length) starts strict and
      // loosens slowly, so each seed finds a path.
      2.6 + attempt * 0.005,
    );
    if (typeof path === "object") return path;
    reasons[path] = (reasons[path] ?? 0) + 1;
  }
  throw new Error(
    `loopPath: no smooth path fits this view ${JSON.stringify(reasons)}`,
  );
}

function candidate(
  rand,
  width,
  height,
  length,
  margin,
  meanSpeed,
  depth,
  turnLimit,
) {
  const range = (lo, hi) => lo + (hi - lo) * rand();
  // Shape: an ellipse or a figure eight, with small harmonics on each axis.
  const small = (k) => ({
    k,
    a: range(0.04, k === 2 ? 0.22 : 0.12) * (rand() < 0.5 ? -1 : 1),
    p: range(0, TAU),
  });
  const px = range(0, TAU);
  const eight = rand() < 0.5;
  const tx = [{ k: 1, a: 1, p: px }, small(2), small(3)];
  const ty = eight
    ? [{ k: 2, a: 1, p: range(0, TAU) }, small(1), small(3)]
    : [
        { k: 1, a: 1, p: px + ((rand() < 0.5 ? -1 : 1) * TAU) / 4 },
        small(2),
        small(3),
      ];
  const raw = (u, terms) =>
    terms.reduce((sum, t) => sum + t.a * Math.sin(TAU * t.k * u + t.p), 0);
  const rawSpeed = (u, terms) =>
    terms.reduce(
      (sum, t) => sum + t.a * TAU * t.k * Math.cos(TAU * t.k * u + t.p),
      0,
    );
  // Fit the shape into the view, inside the margin.
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (let i = 0; i < SAMPLES; i++) {
    const u = i / SAMPLES;
    const x = raw(u, tx),
      y = raw(u, ty);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const m = margin * length;
  if (width - 2 * m <= 0 || height - 2 * m <= 0) return "no room";
  // The path covers a random part of the pond, at a random place in it.
  const fx = range(0.55, 1);
  const fy = range(0.7, 1);
  const sx = (fx * (width - 2 * m)) / (maxX - minX);
  const sy = (fy * (height - 2 * m)) / (maxY - minY);
  const ox = m + range(0, 1 - fx) * (width - 2 * m) - minX * sx;
  const oy = m + range(0, 1 - fy) * (height - 2 * m) - minY * sy;

  // Time warp: u(t) = t/T + sum c_j sin(TAU j t/T) / (TAU j). Its rate stays
  // positive, so the koi never stops or swims backward.
  const warp = [2, 3].map((j) => ({
    j,
    c: range(-0.25, 0.25),
    p: range(0, TAU),
  }));
  const uOf = (s) =>
    s +
    warp.reduce(
      (sum, w) =>
        sum +
        (w.c * (Math.sin(TAU * w.j * s + w.p) - Math.sin(w.p))) / (TAU * w.j),
      0,
    );
  const uRate = (s) =>
    1 + warp.reduce((sum, w) => sum + w.c * Math.cos(TAU * w.j * s + w.p), 0);

  // The period comes from the path length and the mean speed.
  let pathLength = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const u = i / SAMPLES;
    pathLength +=
      Math.hypot(rawSpeed(u, tx) * sx, rawSpeed(u, ty) * sy) / SAMPLES;
  }
  const period = pathLength / (meanSpeed * length);
  if (period < 7 || period > 18) return "period";

  // Sample the kinematics on a table over one period.
  const table = [];
  for (let i = 0; i < SAMPLES; i++) {
    const s = i / SAMPLES;
    const u = uOf(s);
    const rate = uRate(s) / period;
    const vx = rawSpeed(u, tx) * sx * rate;
    const vy = rawSpeed(u, ty) * sy * rate;
    table.push({
      s,
      u,
      x: raw(u, tx) * sx + ox,
      y: raw(u, ty) * sy + oy,
      heading: Math.atan2(vy, vx),
      speed: Math.hypot(vx, vy),
    });
  }
  let minSpeed = Infinity,
    maxSpeed = 0;
  for (const row of table) {
    minSpeed = Math.min(minSpeed, row.speed);
    maxSpeed = Math.max(maxSpeed, row.speed);
  }
  if (minSpeed < 0.12 * length) return "slow";
  const dt = period / SAMPLES;
  for (let i = 0; i < SAMPLES; i++) {
    const next = table[(i + 1) % SAMPLES];
    const prev = table[(i + SAMPLES - 1) % SAMPLES];
    const row = table[i];
    let dh = next.heading - prev.heading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    row.turnRate = dh / (2 * dt);
    row.stroke = Math.min(
      1,
      Math.max(0, (row.speed - minSpeed) / Math.max(1e-6, maxSpeed - minSpeed)),
    );
  }
  // A real koi does not spin in place: reject paths with very tight turns.
  for (const row of table) {
    if ((Math.abs(row.turnRate) / row.speed) * length > turnLimit)
      return "tight turn";
  }
  // Bend: the same target as koi-motion.js, with a lag of 0.15 s.
  const lag = Math.round(0.15 / dt);
  for (let i = 0; i < SAMPLES; i++) {
    const row = table[(i - lag + SAMPLES) % SAMPLES];
    const curvature = row.turnRate / Math.max(row.speed, 0.4 * length);
    table[i].bend = Math.max(
      -1.2,
      Math.min(1.2, -0.3 * curvature * length - 0.2 * row.turnRate),
    );
  }
  // Tail beat: the rate of koi-motion.js, scaled to a whole number of beats.
  let total = 0;
  const cumulative = [];
  for (const row of table) {
    cumulative.push(total);
    total += (0.7 + 2.1 * row.stroke + 0.25 * Math.abs(row.turnRate)) * dt;
  }
  const beats = Math.max(1, Math.round(total));
  const depthPhase = range(0, TAU);

  function at(t) {
    const s = (((t / period) % 1) + 1) % 1;
    const f = s * SAMPLES;
    const i = Math.floor(f) % SAMPLES;
    const j = (i + 1) % SAMPLES;
    const w = f - Math.floor(f);
    const a = table[i];
    const b = table[j];
    const lerp = (p, q) => p + (q - p) * w;
    const angle = (p, q) =>
      p + Math.atan2(Math.sin(q - p), Math.cos(q - p)) * w;
    const beatA = cumulative[i] / total;
    const beatB = j === 0 ? 1 : cumulative[j] / total;
    return {
      x: lerp(a.x, b.x),
      y: lerp(a.y, b.y),
      heading: angle(a.heading, b.heading),
      speed: lerp(a.speed, b.speed),
      turnRate: lerp(a.turnRate, b.turnRate),
      stroke: lerp(a.stroke, b.stroke),
      bend: lerp(a.bend, b.bend),
      phase: (TAU * beats * lerp(beatA, beatB)) % TAU,
      depth: Math.min(
        1,
        Math.max(0, depth + 0.12 * Math.sin(TAU * s + depthPhase)),
      ),
    };
  }
  return { period, beats, at };
}

/** The look of a day: the effect and the body change each day, in turn. */
export function dailyLook(date, effects, bodies) {
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
  if (!Number.isFinite(day)) throw new Error(`dailyLook: bad date ${date}`);
  const effect =
    effects[((day % effects.length) + effects.length) % effects.length];
  // The body steps by a number that has no common factor with the count, so
  // the effect and the body do not repeat the same pairs each week.
  const body =
    bodies[(((day * 5) % bodies.length) + bodies.length) % bodies.length];
  return { effect, body, seed: day };
}
