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
