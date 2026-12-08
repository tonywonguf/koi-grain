// pond-shape: the outline and the coping stones of a small stone koi pond.
//
// The pond lives in "unit space": the long semi-axis of the outer rim is 1, the
// y axis points down, and the center of the outline is the origin. The outline is
// a polar curve: the radius of an ellipse times 1 plus five small harmonics, so it
// is slightly oblong and irregular, but never a plain circle or ellipse. The same
// formula is in the shader of koi-pond.js, so the drawn water and the swim
// boundary of the koi agree.
//
// All functions here are pure. A seed gives the same pond each time.

import { random } from "./koi-motion.js";

const TAU = Math.PI * 2;
/** The most coping stones that the shader can take. */
export const MAX_STONES = 48;
/** The number of outline harmonics (k = 1..HARMONICS). */
export const HARMONICS = 5;

/**
 * Make the pond for a seed. Options:
 *   aspect: the long semi-axis over the short one (default: random 1.28..1.42)
 *   rim: the depth of the coping stones (default 0.15). It does not change the
 *     random order, so a thinner rim keeps the same outline.
 * Returns { a, b, rotation, harmonics: [[amplitude, phase] x5], coping,
 *   overhang, wall, course, brick, mortar, theta0, stones: [{start, end,
 *   width, outer, skew, tone}] }. Lengths are in unit space, angles in radians.
 */
export function pondShape(seed, options = {}) {
  const r = random(seed >>> 0);
  const aspect = options.aspect ?? r.range(1.28, 1.42);
  const shape = {
    a: 1,
    b: 1 / aspect,
    rotation: r.range(-0.1, 0.1),
    // Low harmonics bend the outline (egg, kidney), higher ones make it hand
    // built. Each amplitude has its own range, so no seed gives a plain oval.
    harmonics: [
      [r.range(0.012, 0.03), r.range(0, TAU)],
      [r.range(0.025, 0.05), r.range(0, TAU)],
      [r.range(0.018, 0.035), r.range(0, TAU)],
      [r.range(0.008, 0.018), r.range(0, TAU)],
      [r.range(0.004, 0.01), r.range(0, TAU)],
    ],
    coping: options.rim ?? 0.15, // the depth of a coping stone, from the outer rim inward
    overhang: 0.035, // the stones reach this far over the water
    wall: 0.15, // the submerged wall that shows below the stones
    course: 0.028, // the height of one brick course of the wall
    brick: 0.075, // the length of one brick
    mortar: 0.011, // the width of a mortar joint
    theta0: r.range(0, TAU),
  };
  shape.stones = layStones(shape, r);
  return shape;
}

/** The outline radius at angle `theta` (in the unrotated pond frame). */
export function rimRadius(shape, theta) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const ellipse = (shape.a * shape.b) / Math.hypot(shape.b * c, shape.a * s);
  let wave = 1;
  shape.harmonics.forEach(([amplitude, phase], index) => {
    wave += amplitude * Math.cos((index + 1) * theta + phase);
  });
  return ellipse * wave;
}

/**
 * The signed distance from a unit-space point to the outer rim: negative inside.
 * It is the radial gap divided by the slope factor of the polar curve, which is
 * close to the true distance for the small harmonics of a pond.
 */
export function rimDistance(shape, x, y) {
  const c = Math.cos(shape.rotation);
  const s = Math.sin(shape.rotation);
  const px = x * c + y * s;
  const py = -x * s + y * c;
  const theta = Math.atan2(py, px);
  const radius = rimRadius(shape, theta);
  const slope =
    (rimRadius(shape, theta + 0.01) - rimRadius(shape, theta - 0.01)) / 0.02;
  return (
    (Math.hypot(px, py) - radius) /
    Math.sqrt(1 + (slope * slope) / (radius * radius))
  );
}

/**
 * The signed distance to the edge of the water the koi can reach: the inner
 * edge of the coping plus the overhang. Negative inside.
 */
export function waterDistance(shape, x, y) {
  return rimDistance(shape, x, y) + shape.coping - shape.overhang;
}

/** The box of the outer rim: [minX, minY, maxX, maxY] in unit space. */
export function rimBounds(shape, samples = 360) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const c = Math.cos(shape.rotation);
  const s = Math.sin(shape.rotation);
  for (let i = 0; i < samples; i++) {
    const theta = (i / samples) * TAU;
    const radius = rimRadius(shape, theta);
    const px = Math.cos(theta) * radius;
    const py = Math.sin(theta) * radius;
    const x = px * c - py * s;
    const y = px * s + py * c;
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/**
 * Fit the pond into a canvas of `width` x `height` cells, with `margin` cells
 * free on each side for the ground shadow. Returns { scale, cx, cy }: cells per
 * unit and the cell position of the unit origin.
 */
export function fitPond(shape, width, height, margin = 3) {
  const [x0, y0, x1, y1] = rimBounds(shape);
  const scale = Math.max(
    1e-6,
    Math.min(
      (width - 2 * margin) / (x1 - x0),
      (height - 2 * margin) / (y1 - y0),
    ),
  );
  return {
    scale,
    cx: width / 2 - ((x0 + x1) / 2) * scale,
    cy: height / 2 - ((y0 + y1) / 2) * scale,
  };
}

// Coping stones of varied length around the rim. The stones are laid by arc
// length on the middle line of the coping, so a stone on a tight bend is not
// shorter on the screen than a stone on a straight run.
function layStones(shape, r) {
  const samples = 720;
  const arc = [0];
  let previous = null;
  for (let i = 0; i <= samples; i++) {
    const theta = shape.theta0 + (i / samples) * TAU;
    const radius = rimRadius(shape, theta) - shape.coping / 2;
    const point = [Math.cos(theta) * radius, Math.sin(theta) * radius];
    if (previous)
      arc.push(
        arc[arc.length - 1] +
          Math.hypot(point[0] - previous[0], point[1] - previous[1]),
      );
    previous = point;
  }
  const perimeter = arc[samples];
  // A coping stone is about two times longer than it is deep.
  const count = Math.max(
    8,
    Math.min(MAX_STONES, Math.round(perimeter / (2.1 * shape.coping))),
  );
  const lengths = Array.from({ length: count }, () => r.range(0.6, 1.5));
  const total = lengths.reduce((sum, value) => sum + value, 0);
  const stones = [];
  let along = 0;
  let index = 0;
  const thetaAt = (distance) => {
    while (index < samples && arc[index + 1] < distance) index++;
    const span = arc[index + 1] - arc[index] || 1;
    return ((index + (distance - arc[index]) / span) / samples) * TAU;
  };
  for (let i = 0; i < count; i++) {
    const start = thetaAt(along);
    along += (lengths[i] / total) * perimeter;
    const end = i === count - 1 ? TAU : thetaAt(along);
    stones.push({
      start, // radians after theta0
      end,
      length: (lengths[i] / total) * perimeter, // arc length on the middle line
      width: r.range(0.86, 1.14), // depth of this stone relative to the coping
      outer: r.range(-0.008, 0.012), // how far the stone stands out past the rim
      skew: r.range(-0.12, 0.12), // the inner edge is not parallel to the rim
      tone: r.range(-1, 1), // lighter or darker stone
    });
  }
  return stones;
}

/** The index of the stone at angle `theta` (unrotated pond frame). */
export function stoneAt(shape, theta) {
  const t = (((theta - shape.theta0) % TAU) + TAU) % TAU;
  for (let i = 0; i < shape.stones.length; i++) {
    if (t < shape.stones[i].end) return i;
  }
  return shape.stones.length - 1;
}

/**
 * The shader values of the pond: a Float32Array of 4 x MAX_STONES (start,
 * width, outer, skew) and a Float32Array of 2 x HARMONICS (amplitude, phase).
 */
export function shapeUniforms(shape) {
  const stones = new Float32Array(4 * MAX_STONES);
  shape.stones.forEach((stone, i) =>
    stones.set([stone.start, stone.width, stone.outer, stone.skew], i * 4),
  );
  const harmonics = new Float32Array(2 * HARMONICS);
  shape.harmonics.forEach((pair, i) => harmonics.set(pair, i * 2));
  return { stones, harmonics, tones: shape.stones.map((stone) => stone.tone) };
}
