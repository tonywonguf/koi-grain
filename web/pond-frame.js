// pond-frame: the pure helpers of the koi pond renderer.
//
// 1. The palette: parse the five site tokens and order the neutral ones by
//    lightness, so the pond takes its contrast from the colors, not their names.
// 2. A fixed-step clock: the koi advances in whole steps of 1/60 s, and the
//    renderer draws a state between the last two steps. The path is then the
//    same at any frame rate, and a frame that comes late does not jolt the koi.
// 3. The tail pose blend: the two nearest phase frames and the two nearest
//    stroke levels, with their mix shares.
// 4. A critically damped spring for the parallax offset.

import { angleTo } from "./koi-motion.js";

const TAU = Math.PI * 2;
export const TOKENS = ["surface", "content", "muted", "accent", "signal"];

/** A default palette, so a page with no tokens still shows a pond. */
export const DEFAULT_PALETTE = {
  light: {
    surface: "#f3efe6",
    content: "#1d2321",
    muted: "#8a8f86",
    accent: "#2f7d72",
    signal: "#d2552f",
  },
  dark: {
    surface: "#121615",
    content: "#e9e5da",
    muted: "#6f746c",
    accent: "#5fb3a3",
    signal: "#f07a4f",
  },
};

/** Parse "#rgb", "#rrggbb" or "rgb(r, g, b)" into [r, g, b] in 0..1, or null. */
export function parseColor(text) {
  if (typeof text !== "string") return null;
  const value = text.trim();
  let match = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (match) {
    let hex = match[1];
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
    const n = parseInt(hex, 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  match = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (match)
    return [match[1], match[2], match[3]].map((c) => Math.min(255, +c) / 255);
  return null;
}

/** Relative luminance (WCAG) of an [r, g, b] color in 0..1. */
export function luminance([r, g, b]) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * The token set for a mode. `input` is either one token set
 * {surface, content, muted, accent, signal} or {light: {...}, dark: {...}}.
 * `dark` is a boolean. A missing or bad token comes from DEFAULT_PALETTE.
 */
export function pickTokens(input, dark) {
  const mode = dark ? "dark" : "light";
  const set = input && (input[mode] ?? (input.surface ? input : null));
  const out = {};
  for (const name of TOKENS) {
    out[name] =
      parseColor(set?.[name]) ?? parseColor(DEFAULT_PALETTE[mode][name]);
  }
  return out;
}

/**
 * The shader order of the tokens: [dark, mid, light, accent, signal]. The three
 * neutral tokens (surface, content, muted) are sorted by luminance.
 */
export function orderTokens(tokens) {
  const neutral = ["surface", "content", "muted"]
    .map((name) => tokens[name])
    .sort((x, y) => luminance(x) - luminance(y));
  return [...neutral, tokens.accent, tokens.signal];
}

/** The shader colors as one Float32Array of 5 x 3 values. */
export function paletteUniform(tokens) {
  return new Float32Array(orderTokens(tokens).flat());
}

/**
 * A fixed-step clock. advance(seconds) returns the number of whole steps to run
 * now. `alpha` is the share of the next step that has passed, for the draw. A
 * gap longer than `maxGap` is cut, so a koi that nobody saw does not race.
 */
export function createClock(step = 1 / 60, maxGap = 0.25) {
  let pending = 0;
  return {
    step,
    advance(seconds) {
      pending += Math.min(Math.max(seconds, 0), maxGap);
      const steps = Math.floor(pending / step + 1e-9);
      pending -= steps * step;
      if (pending < 0) pending = 0;
      return steps;
    },
    get alpha() {
      return Math.min(1, pending / step);
    },
    reset() {
      pending = 0;
    },
  };
}

/** The values of a koi state that the draw uses. */
export const POSE_KEYS = [
  "x",
  "y",
  "heading",
  "phase",
  "stroke",
  "bend",
  "depth",
];

/** A copy of the draw values of a koi state. */
export function snapshot(state) {
  const out = {};
  for (const key of POSE_KEYS) out[key] = state[key];
  return out;
}

/**
 * The pose between two snapshots at share `t` (0 = `from`, 1 = `to`). Angles
 * take the short way round, and the tail phase only moves forward.
 */
export function blendPose(from, to, t) {
  const lerp = (a, b) => a + (b - a) * t;
  let phaseStep = (((to.phase - from.phase) % TAU) + TAU) % TAU;
  return {
    x: lerp(from.x, to.x),
    y: lerp(from.y, to.y),
    heading: from.heading + angleTo(from.heading, to.heading) * t,
    phase: (from.phase + phaseStep * t) % TAU,
    stroke: lerp(from.stroke, to.stroke),
    bend: lerp(from.bend, to.bend),
    depth: lerp(from.depth, to.depth),
  };
}

/**
 * The four frames for a pose and their mix: frames [a, b, c, d] are
 * (phase i, stroke j), (phase i+1, stroke j), (phase i, stroke j+1) and
 * (phase i+1, stroke j+1). `phaseMix` is the share of phase i+1, and `strokeMix`
 * the share of stroke j+1. The sheet must have one bend (straight poses).
 */
export function tailPose(grid, phase, stroke) {
  const phases = grid.phases;
  const turn = (((phase / TAU) % 1) + 1) % 1;
  const position = turn * phases;
  const i = Math.floor(position) % phases;
  const next = (i + 1) % phases;
  const phaseMix = position - Math.floor(position);
  const strokes = grid.strokes;
  let low = 0;
  while (low < strokes.length - 2 && stroke > strokes[low + 1]) low++;
  const high = Math.min(low + 1, strokes.length - 1);
  const span = strokes[high] - strokes[low];
  const strokeMix =
    span > 0 ? Math.min(1, Math.max(0, (stroke - strokes[low]) / span)) : 0;
  const frame = (strokeIndex, phaseIndex) => strokeIndex * phases + phaseIndex;
  return {
    frames: [
      frame(low, i),
      frame(low, next),
      frame(high, i),
      frame(high, next),
    ],
    phaseMix,
    strokeMix,
  };
}

/**
 * One step of a critically damped spring toward `target`, exact for any `dt`.
 * `state` is {x, v}. `omega` sets the speed: it settles in about 4/omega s.
 */
export function springStep(state, target, dt, omega = 6) {
  const x = state.x - target;
  const e = Math.exp(-omega * dt);
  const temp = (state.v + omega * x) * dt;
  return {
    x: target + (x + temp) * e,
    v: (state.v - omega * temp) * e,
  };
}

/**
 * The parallax aim from the pointer and the scroll position, each in -1..1.
 * `pointer` is the pointer position relative to the pond center, in viewport
 * sizes (or null), and `scroll` is how far the pond center is from the middle of
 * the viewport, in viewport heights. Returns [x, y] in -1..1.
 */
export function parallaxAim(pointer, scroll) {
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const px = pointer ? clamp(pointer[0] * 2) : 0;
  const py = pointer ? clamp(pointer[1] * 2) : 0;
  return [px, clamp(py * 0.6 + clamp(scroll * 2) * 0.6)];
}

// --- 5. The pixel-art pond colors ---

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055;

/** OKLab [L, a, b] of an [r, g, b] color in 0..1. */
export function toOklab([r, g, b]) {
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** [r, g, b] in 0..1 (clamped) of an OKLab color. */
export function fromOklab([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return rgb.map((c) => Math.min(1, Math.max(0, gam(c))));
}

/** Mix two colors in OKLab: t = 0 gives x, t = 1 gives y. */
export function mixColor(x, y, t) {
  const p = toOklab(x);
  const q = toOklab(y);
  return fromOklab(p.map((v, i) => v + (q[i] - v) * t));
}

/** WCAG contrast of two [r, g, b] colors. */
export function contrastOf(x, y) {
  const a = luminance(x);
  const b = luminance(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * Move `color` toward `target` in steps of 5 % until it has `min` contrast on
 * `against`. Returns the first color that passes, or the target.
 */
export function ensureContrast(color, against, min, target) {
  for (let k = 0; k <= 20; k++) {
    const c = mixColor(color, target, k / 20);
    if (contrastOf(c, against) >= min) return c;
  }
  return target;
}

/** The OKLCH hue of a color in degrees, 0..360. */
export function hueOf(color) {
  const [, a, b] = toOklab(color);
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
}

/** The names of the pond colors, in the shader order (uCol[i]). */
export const POND_COLORS = [
  "water", // the flat water
  "deep", // the deeper water near the rim, the overhang and the koi shadow
  "glint", // a caustic glint
  "ripple", // a ripple ring
  "stoneA", // the face of a stone, tone A
  "stoneB", // the face of a stone, tone B
  "stoneHi", // the 1 px top highlight of a stone
  "stoneLo", // the 1 px bottom shadow of a stone
  "gap", // the joint between two stones
  "ground", // the drop shadow of the pond on the page
  "koiLight", // the light body of the koi
  "koiMid", // the mid body of the koi
  "koiSpot", // the color spots of the koi, and the food
  "outline", // the 1 px outline of the koi
  "petal", // spring: a petal
  "petalShade",
  "leaf", // autumn: a leaf
  "leafShade",
  "pad", // summer: a lily pad
  "padShade",
  "flower", // summer: the flower on the pad
  "ice", // winter: the thin ice at the edge
  "iceEdge",
];

/**
 * The pond colors for one token set. Each color is a token, or a mix of two
 * tokens in OKLab, so the pond follows the palette of the page. Returns an
 * object with one [r, g, b] per name of POND_COLORS.
 */
export function pondColors(tokens, dark) {
  const [D, M, Lt, A, S] = orderTokens(tokens);
  const darker = (c, k) => {
    const [L, a, b] = toOklab(c);
    return fromOklab([L * k, a * k, b * k]);
  };
  // The water is one flat dark color with a trace of the accent; the deep water
  // is one step darker (1.3:1 or more), so the soft dither near the rim shows.
  const deep = dark ? mixColor(D, A, 0.06) : D;
  const water = ensureContrast(mixColor(D, A, dark ? 0.2 : 0.1), deep, 1.3, M);
  // The spot color: the one of accent and signal that shows best on the water.
  const spotBase = contrastOf(A, water) >= contrastOf(S, water) ? A : S;
  const koiSpot = ensureContrast(spotBase, water, 2.2, Lt);
  // The warm color (more red than blue) for petals and leaves.
  const warm = A[0] - A[2] >= S[0] - S[2] ? A : S;
  // The color nearest to green (hue 140) for the lily pad.
  const hueGap = (c) => Math.abs(((hueOf(c) - 140 + 540) % 360) - 180);
  const green = hueGap(A) <= hueGap(S) ? A : S;
  const leaf = ensureContrast(warm, water, 2, Lt);
  const pad = ensureContrast(green, water, 1.8, Lt);
  const stoneA = dark ? mixColor(D, M, 0.62) : mixColor(M, Lt, 0.5);
  const page = tokens.surface;
  return {
    water,
    deep,
    glint: mixColor(Lt, A, 0.1),
    ripple: mixColor(water, Lt, 0.45),
    stoneA,
    stoneB: dark ? mixColor(D, M, 0.5) : mixColor(M, Lt, 0.32),
    stoneHi: dark ? mixColor(M, Lt, 0.4) : mixColor(stoneA, Lt, 0.75),
    stoneLo: dark ? mixColor(D, M, 0.25) : mixColor(M, D, 0.45),
    gap: dark ? mixColor(D, M, 0.12) : mixColor(M, D, 0.6),
    ground: dark ? darker(page, 0.6) : mixColor(page, D, 0.2),
    koiLight: Lt,
    koiMid: mixColor(Lt, M, 0.55),
    koiSpot,
    outline: darker(deep, 0.55),
    petal: ensureContrast(mixColor(warm, Lt, 0.55), water, 2.5, Lt),
    petalShade: leaf,
    leaf,
    leafShade: mixColor(leaf, D, 0.3),
    pad,
    padShade: mixColor(pad, water, 0.45),
    flower: ensureContrast(mixColor(warm, Lt, 0.4), pad, 1.6, Lt),
    ice: ensureContrast(mixColor(Lt, A, 0.12), water, 2.5, Lt),
    iceEdge: Lt,
  };
}

/** The pond colors as one Float32Array in POND_COLORS order (for uCol). */
export function pondColorUniform(colors) {
  return new Float32Array(POND_COLORS.flatMap((name) => colors[name]));
}

// --- 6. The seasonal detail ---

/** The season numbers of the shader: 0 none, 1 spring, 2 summer, 3 autumn, 4 winter. */
export const SEASONS = ["", "spring", "summer", "autumn", "winter"];
export const seasonIndex = (name) => Math.max(0, SEASONS.indexOf(name ?? ""));
/** The most floaters (petals, pads, leaves) that the shader takes. */
export const MAX_FLOAT = 6;

/**
 * The floaters of a season at `time` seconds: [x, y, angle, size] each, in unit
 * space. Each floater drifts slowly on its own closed loop and turns. `inside`
 * (x, y) must return the water distance (negative in the water); a floater that
 * the loop takes too near the rim is pulled in toward the center.
 * spring: 5 petals, summer: 1 lily pad (and a small one), autumn: 3 leaves,
 * winter: none (the shader draws the ice edge).
 */
export function floaters(season, time, inside, center = [0, 0]) {
  const plan = {
    spring: { n: 5, size: 0.034, speed: 0.05, spin: 0.35 },
    summer: { n: 2, size: 0.12, speed: 0.012, spin: 0.04 },
    autumn: { n: 3, size: 0.06, speed: 0.035, spin: 0.25 },
  }[season];
  if (!plan) return [];
  const out = [];
  for (let i = 0; i < plan.n; i++) {
    // A fixed loop per floater: a radius share, a phase and a direction.
    const share = 0.25 + 0.5 * ((i * 0.618034 + 0.31) % 1);
    const phase = i * 2.39996 + 0.7;
    const dir = i % 2 ? -1 : 1;
    const w = (plan.speed / share) * dir;
    let x = center[0] + share * 0.82 * Math.cos(phase + w * time);
    let y = center[1] + share * 0.55 * Math.sin(phase + w * time * 1.13);
    const size = plan.size * (season === "summer" && i ? 0.55 : 1);
    // Pull in until the whole floater is in the water.
    for (let k = 0; k < 20 && inside(x, y) > -size * 1.3; k++) {
      x = center[0] + (x - center[0]) * 0.92;
      y = center[1] + (y - center[1]) * 0.92;
    }
    out.push([x, y, phase + plan.spin * dir * time, size]);
  }
  return out;
}

/** The floaters as one Float32Array of MAX_FLOAT x 4 values (size 0 = none). */
export function floaterUniform(list) {
  const out = new Float32Array(MAX_FLOAT * 4);
  list.slice(0, MAX_FLOAT).forEach((f, i) => out.set(f, i * 4));
  return out;
}
