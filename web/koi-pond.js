// koi-pond: the git-koi koi in a small stone pond, drawn in the palette and the
// 8x8 Bayer dither of the page that holds it.
//
// One WebGL2 fragment pass draws a clean pixel-art pond: the ground shadow, flat
// coping stones with a 1 px highlight and shadow, flat water with a soft dither
// only near the rim, glints, ripple rings, the koi with a 1 px outline and a
// drop shadow, and a seasonal detail. The canvas has one pixel per cell, and CSS
// scales it up with sharp edges. Each opaque pixel is one of the pond colors
// (pondColors in pond-frame.js), which come from the five palette tokens.
// docs/pond.md gives the design, the mount API and the measurements.

import { BITES, FOOD_LIFE, MAX_FOOD, MOUTH_AHEAD, createKoi, hashSeed } from "./koi-motion.js";
import {
  MAX_STONES,
  fitPond,
  pondShape,
  rimBounds,
  shapeUniforms,
  waterDistance,
} from "./pond-shape.js";
import {
  MAX_FLOAT,
  POND_COLORS,
  blendPose,
  createClock,
  floaterUniform,
  floaters,
  parallaxAim,
  pickTokens,
  pondColorUniform,
  pondColors,
  seasonIndex,
  snapshot,
  springStep,
  tailPose,
} from "./pond-frame.js";

const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
#define TAU 6.28318531
// The pond colors (POND_COLORS in pond-frame.js).
#define WATER 0
#define DEEP 1
#define GLINT 2
#define RIPPLE 3
#define STONE_A 4
#define STONE_B 5
#define STONE_HI 6
#define STONE_LO 7
#define GAP 8
#define GROUND 9
#define KOI_LIGHT 10
#define KOI_MID 11
#define KOI_SPOT 12
#define OUTLINE 13
#define PETAL 14
#define PETAL_SHADE 15
#define LEAF 16
#define LEAF_SHADE 17
#define PAD 18
#define PAD_SHADE 19
#define FLOWER 20
#define ICE 21
#define ICE_EDGE 22
uniform vec2 uRes;        // canvas size in cells
uniform vec3 uFit;        // cells per unit, cell x and y of the unit origin
uniform vec2 uRot;        // cos, sin of the pond rotation
uniform vec2 uHarm[5];    // outline harmonics: amplitude, phase
uniform vec4 uShape;      // a, b, coping depth, overhang
uniform vec4 uWallInfo;   // (unused), (unused), (unused), mortar width
uniform vec4 uStones[${MAX_STONES}]; // start angle, depth, outer, skew
uniform vec4 uTones[${MAX_STONES / 4}];
uniform int uStoneN;
uniform float uTheta0;
uniform vec3 uCol[${POND_COLORS.length}];
uniform sampler2D uSheet;
uniform vec4 uRect[4];    // the four tail frames: sheet x, y, width, height
uniform vec2 uOff[4];     // the left top corner of each frame, from the head
uniform vec2 uMix;        // phase share, stroke share
uniform vec4 uKoi;        // head x, y (unit), cos, sin of the heading
uniform vec3 uBody;       // texels per unit, body curvature per texel, depth
uniform vec2 uPar;        // parallax offset of the deepest layer, in units
uniform float uTime;
uniform vec4 uRipples[8]; // x, y (unit), start time, strength
uniform vec4 uFood[3];    // x, y (unit), size in cells (2 whole, 1 bitten), visibility
uniform vec3 uMouth;      // the mouth point x, y (unit), 1 while the mouth is open
uniform int uSeason;      // 0 none, 1 spring, 2 summer, 3 autumn, 4 winter
uniform vec4 uFloat[${MAX_FLOAT}]; // x, y (unit), angle, size (unit; 0 = none)
out vec4 outColor;

float T;   // the Bayer threshold of this cell (only for the soft rim dither)

// The standard 8x8 Bayer matrix M[y][x] (first row 0 32 8 40 2 34 10 42).
float bayer8(ivec2 v) {
  int x = v.y & 7;
  int xy = x ^ (v.x & 7);
  int m = ((xy & 1) << 5) | ((x & 1) << 4) | ((xy & 2) << 2) | ((x & 2) << 1) | ((xy & 4) >> 1) | ((x & 4) >> 2);
  return (float(m) + 0.5) / 64.0;
}

float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

float rho(float th) {
  float c = cos(th), s = sin(th);
  float r = uShape.x * uShape.y / length(vec2(uShape.y * c, uShape.x * s));
  float w = 1.0;
  for (int k = 0; k < 5; k++) w += uHarm[k].x * cos(float(k + 1) * th + uHarm[k].y);
  return r * w;
}

// Signed distance to the outer rim (negative inside), the angle, the radius.
vec3 outline(vec2 u) {
  vec2 p = vec2(u.x * uRot.x + u.y * uRot.y, -u.x * uRot.y + u.y * uRot.x);
  float th = atan(p.y, p.x);
  float r = rho(th);
  float dr = (rho(th + 0.01) - rho(th - 0.01)) / 0.02;
  return vec3((length(p) - r) / sqrt(1.0 + dr * dr / (r * r)), th, r);
}

// --- the koi ---
vec4 texel(int f, vec2 q) {
  vec4 rect = uRect[f];
  if (q.x < 0.0 || q.y < 0.0 || q.x >= rect.z || q.y >= rect.w) return vec4(0.0);
  vec4 c = texelFetch(uSheet, ivec2(rect.xy + q), 0);
  return vec4(c.rgb * c.a, c.a);
}
// The frames are straight; the spine curls on a circular arc from the head.
vec2 unbend(vec2 local) {
  float curve = uBody.y;
  if (abs(curve) < 1e-6 || local.x > 0.0) return local;
  float radius = 1.0 / curve;
  vec2 v = vec2(local.x, local.y + radius);
  float side = sign(radius);
  float along = radius * atan(-v.x * side, v.y * side);
  if (along < 0.0) return local;
  return vec2(-along, side * length(v) - radius);
}
// The koi at a unit point: the four tail frames, mixed, premultiplied. One
// sample per cell, so the edge is crisp.
vec4 koiAt(vec2 u) {
  vec2 d = (u - uKoi.xy) * uBody.x;
  if (dot(d, d) > 40000.0) return vec4(0.0);
  vec2 local = vec2(d.x * uKoi.z + d.y * uKoi.w, -d.x * uKoi.w + d.y * uKoi.z);
  local = unbend(local / (1.0 - 0.1 * uBody.z));
  vec4 a = mix(texel(0, floor(local - uOff[0])), texel(1, floor(local - uOff[1])), uMix.x);
  vec4 b = mix(texel(2, floor(local - uOff[2])), texel(3, floor(local - uOff[3])), uMix.x);
  return mix(a, b, uMix.y);
}
// Three solid koi tones: the strong colors go to the spot color, the rest to
// light or mid by lightness.
vec3 koiInk(vec3 k) {
  float chroma = max(k.r, max(k.g, k.b)) - min(k.r, min(k.g, k.b));
  if (chroma > 0.22) return uCol[KOI_SPOT];
  return luma(k) > 0.55 ? uCol[KOI_LIGHT] : uCol[KOI_MID];
}

// Caustic glints: thin bright lines, kept only in a few moving patches.
float caustic(vec2 p) {
  float t = uTime;
  float n = noise(p * 4.0 + vec2(t * 0.09, t * 0.06)) * 0.65
          + noise(p * 9.0 - vec2(t * 0.07, -t * 0.1)) * 0.35;
  float lines = pow(1.0 - abs(sin(n * 8.0 + t * 0.4)), 16.0);
  return lines * smoothstep(0.55, 0.75, noise(p * 2.2 - vec2(t * 0.05, t * 0.03)));
}

// The ripple rings: 1 cell wide; the strength of the ring at p, or 0.
float rings(vec2 p, float cell) {
  float best = 0.0;
  for (int i = 0; i < 8; i++) {
    vec4 r = uRipples[i];
    float life = 0.8 + 1.7 * r.w;
    float age = uTime - r.z;
    if (r.w <= 0.0 || age < 0.0 || age > life) continue;
    float radius = 0.015 + age * 0.16;
    if (abs(length(p - r.xy) - radius) < cell * 0.6)
      best = max(best, 1.0 - age / life);
  }
  return best;
}

// A seasonal floater at p: a color number, or -1.
int floater(vec2 p, float cell) {
  for (int i = 0; i < ${MAX_FLOAT}; i++) {
    vec4 f = uFloat[i];
    if (f.w <= 0.0) continue;
    vec2 d = p - f.xy;
    if (dot(d, d) > f.w * f.w * 2.2) continue;
    float c = cos(f.z), s = sin(f.z);
    vec2 q = vec2(d.x * c + d.y * s, -d.x * s + d.y * c) / f.w;
    float px = cell / f.w;  // one cell in floater units
    if (uSeason == 1) {
      // A petal: a drop with a darker tip.
      if (length(q * vec2(1.0, 1.9)) < 1.0) return q.x > 0.4 ? PETAL_SHADE : PETAL;
    } else if (uSeason == 3) {
      // A leaf: a pointed lens with a midrib, an edge and a stem.
      float h = 0.45 * (1.0 - q.x * q.x);
      if (abs(q.x) < 1.0 && abs(q.y) < h)
        return abs(q.y) < px * 0.5 || abs(q.y) > h - px ? LEAF_SHADE : LEAF;
      if (q.x > -1.0 - 3.0 * px && q.x < -0.9 && abs(q.y) < px * 0.5) return LEAF_SHADE;
    } else if (uSeason == 2) {
      // A lily pad: a disc with a notch and a rim; a flower on the big pad.
      float r = length(q);
      float a = atan(q.y, q.x);
      if (r < 1.0 && (abs(a) > 0.3 || r < 0.1)) {
        if (i == 0 && length(q - vec2(-0.32, -0.28)) < 0.24) return FLOWER;
        if (r > 1.0 - 1.2 * px) return PAD_SHADE;
        if (r > 0.25 && abs(fract(a / TAU * 7.0 + 0.5) - 0.5) * TAU / 7.0 * r < px * 0.5) return PAD_SHADE;
        return PAD;
      }
    }
  }
  return -1;
}

void main() {
  ivec2 ic = ivec2(gl_FragCoord.xy);
  T = bayer8(ic);
  vec2 cellPos = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float cell = 1.0 / uFit.x;            // one cell in units
  vec2 u = (cellPos - uFit.yz) * cell;  // unit space, y down
  vec2 L = vec2(-0.6, -0.8);            // toward the light: top left

  vec3 o = outline(u);
  float t = mod(o.y - uTheta0, TAU);
  int stone = 0;
  for (int i = 1; i < ${MAX_STONES}; i++) {
    if (i >= uStoneN || t < uStones[i].x) break;
    stone = i;
  }
  vec4 st = uStones[stone];
  float s1 = stone + 1 < uStoneN ? uStones[min(stone + 1, ${MAX_STONES - 1})].x : TAU;
  float f = (t - st.x) / max(s1 - st.x, 1e-4);
  float radius = o.z - uShape.z * 0.5;
  float joint = min(t - st.x, s1 - t) * radius;   // arc distance to the nearest joint
  float q = st.z - o.x;                            // depth inside the outer edge
  float depth = uShape.z * st.y * (1.0 + st.w * (2.0 * f - 1.0));
  float mortar = max(uWallInfo.w, cell * 1.05);

  // 1. Ground outside the stones: transparent, with a solid pixel drop shadow.
  if (q < 0.0) {
    float ds = outline(u - vec2(0.016, 0.026)).x;
    outColor = ds < 0.0 ? vec4(uCol[GROUND], 1.0) : vec4(0.0);
    return;
  }

  // 2. A flat coping stone with a 1 px top highlight and a 1 px bottom shadow,
  // or the joint between two stones.
  if (q < depth) {
    if (joint < mortar * 0.5) {
      outColor = vec4(uCol[GAP], 1.0);
      return;
    }
    vec2 n = vec2(cos(o.y), sin(o.y));
    n = vec2(n.x * uRot.x - n.y * uRot.y, n.x * uRot.y + n.y * uRot.x); // outward
    vec2 tangent = vec2(-n.y, n.x);
    float eOut = q, eIn = depth - q, eJoint = joint - mortar * 0.5;
    // Round the corners of each stone: a corner cell outside the round is a gap.
    float corner = max(0.012, cell * 1.8);
    float side = min(eOut, eIn);
    if (eJoint < corner && side < corner && length(vec2(corner - eJoint, corner - side)) > corner) {
      outColor = side == eOut ? vec4(0.0) : vec4(uCol[GAP], 1.0);
      return;
    }
    float e = min(eOut, min(eIn, eJoint));
    vec2 facing = e == eOut ? n : e == eIn ? -n : (t - st.x < s1 - t ? -tangent : tangent);
    float tone = uTones[stone / 4][stone % 4];
    vec3 c = tone > 0.0 ? uCol[STONE_A] : uCol[STONE_B];
    if (e < cell) {
      float lit = dot(facing, L);
      if (lit > 0.25) c = uCol[STONE_HI];
      else if (lit < -0.25) c = uCol[STONE_LO];
    }
    outColor = vec4(c, 1.0);
    return;
  }

  // 3. The water: one flat color, a soft dither to the deep color near the
  // rim, the overhang shadow, glints, ripples, the koi and the surface layer.
  float inWater = q - depth;  // distance in from the inner edge of the stones
  vec3 color = uCol[WATER];
  float rim = 1.0 - inWater / 0.1;
  if (rim > 0.0 && rim * rim * 0.8 > T) color = uCol[DEEP];
  bool shade = outline(u + L * 0.03).x + uShape.z > 0.0;
  if (shade) color = uCol[DEEP];
  // The koi shadow on the pond floor: a solid copy of the koi, down and right.
  vec2 drop = vec2(0.045, 0.065) * (1.0 - 0.6 * uBody.z);
  if (koiAt(u - uPar * 1.5 - drop).a > 0.5) { color = uCol[DEEP]; shade = true; }
  if (!shade) {
    float ca = caustic(u - uPar * 0.4);
    if (ca > 0.85) color = uCol[GLINT];
    else if (ca > 0.7) color = uCol[RIPPLE];
  }
  float ring = rings(u, cell);
  if (ring > 0.0 && ring * 1.6 > T) color = uCol[RIPPLE];

  // The koi, with a 1 px outline.
  vec2 ku = u - uPar;
  vec4 k = koiAt(ku);
  if (k.a > 0.5) {
    color = koiInk(k.rgb / k.a);
    // The open mouth: a 1-cell dark notch at the snout tip, for 2 to 3 frames.
    if (uMouth.z > 0.5 && length(ku - (uMouth.xy - uKoi.zw * cell * 1.5)) < cell * 0.75)
      color = uCol[OUTLINE];
  }
  else if (max(max(koiAt(ku + vec2(cell, 0.0)).a, koiAt(ku - vec2(cell, 0.0)).a),
               max(koiAt(ku + vec2(0.0, cell)).a, koiAt(ku - vec2(0.0, cell)).a)) > 0.5)
    color = uCol[OUTLINE];

  // Winter: a thin ice edge along the stones, 0 to 3 cells wide, in patches.
  if (uSeason == 4) {
    float ice = cell * 4.5 * max(0.0, noise(vec2(t * 7.0, 0.5)) - 0.35);
    if (inWater < ice - cell) color = uCol[ICE];
    else if (inWater < ice) color = uCol[ICE_EDGE];
  }
  // Spring petals, a summer lily pad, autumn leaves float on the surface.
  int fl = floater(u - uPar * 0.4, cell);
  if (fl >= 0) color = uCol[fl];

  // Food floats on the surface, above the koi: a small pellet of 2 x 2 cells
  // (1 cell after the first bite), with a 1-cell drop shadow down and right.
  for (int i = 0; i < 3; i++) {
    vec4 fd = uFood[i];
    if (fd.w <= 0.5) continue;
    vec2 pc = floor((u - uPar * 0.4 - fd.xy) / cell + fd.z * 0.5);
    if (pc.x >= 0.0 && pc.y >= 0.0 && pc.x < fd.z && pc.y < fd.z) color = uCol[KOI_SPOT];
    else if (pc.x >= 1.0 && pc.y >= 1.0 && pc.x <= fd.z && pc.y <= fd.z && !shade) color = uCol[DEEP];
  }
  outColor = vec4(color, 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(shader) || "shader compile failed");
  return shader;
}

async function loadImage(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  // Some servers send WebP as application/octet-stream; the name is correct.
  const type = url.endsWith(".webp") ? "image/webp" : "image/png";
  const blob = new Blob([await response.arrayBuffer()], { type });
  return createImageBitmap(blob, {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
}

/** The koi length in units (the long semi-axis of the rim is 1). The koi is the
 * hero of the pond: 0.82 units, about 1.7 times the old 0.48. */
export const KOI_LENGTH = 0.82;
/** The pellet size in cells: 2 when whole, 1 after the first bite. */
export const foodCells = (food) => ((food.bites ?? 0) * 2 >= BITES ? 1 : 2);

/**
 * Mount a koi pond in `element` (a block with a size, for example
 * `aspect-ratio: 3 / 2`). Options:
 *   palette: one token set {surface, content, muted, accent, signal}, or
 *     {light: {...}, dark: {...}}, or "css" to read the custom properties
 *     --surface, --content, --muted, --accent and --signal from the element
 *     (default "css"; a missing token comes from a default palette)
 *   mode: "light", "dark" or "auto" (prefers-color-scheme; default "auto")
 *   base: the folder with koi.json and the sheets (default "koi")
 *   body: a baked body name (default "white")
 *   cell: the dither cell in CSS pixels (default 2)
 *   seed: the pond shape seed (default: a fixed seed, so the pond stays the same)
 *   rim: the depth of the coping stones in units (default 0.15)
 *   season: "spring", "summer", "autumn" or "winter" adds petals, a lily pad,
 *     leaves or a thin ice edge (default: none)
 *   parallax: true or false (default true; always off for reduced motion)
 *   still: true forces one still frame (default: prefers-reduced-motion)
 *   label: the text alternative of the canvas
 *   waterSpeed: the speed of the caustics and ripples (default 1; 0 stops them)
 *   tailBlend, fixedStep: true (default); false only to measure the old motion
 * Returns a controller: set({palette, mode, body, parallax, season}), feed(x, y)
 * in unit space, draw(), stats, colors (the pond colors in 0..255), destroy().
 */
export async function mountPond(element, options = {}) {
  const opts = {
    palette: "css",
    mode: "auto",
    base: "koi",
    body: "white",
    cell: 2,
    parallax: true,
    waterSpeed: 1,
    tailBlend: true,
    fixedStep: true,
    label: "A koi swims in a small stone pond.",
    ...options,
  };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const darkQuery = matchMedia("(prefers-color-scheme: dark)");
  const still = () => opts.still ?? reduce.matches;

  const canvas = document.createElement("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", opts.label);
  canvas.style.cssText =
    "display:block;margin:auto;image-rendering:pixelated;touch-action:manipulation";
  element.append(canvas);

  const shape = pondShape(opts.seed ?? hashSeed("koi-pond", "tonywonguf"), {
    rim: opts.rim,
  });
  const bounds = rimBounds(shape);
  const shapeData = shapeUniforms(shape);

  const manifest = await (await fetch(`${opts.base}/koi.json`)).json();
  const bodyName = manifest.bodies[opts.body]
    ? opts.body
    : Object.keys(manifest.bodies)[0];
  const entry = manifest.bodies[bodyName].swim;
  const [sheet, image] = await Promise.all([
    fetch(`${opts.base}/${entry.meta}`).then((response) => response.json()),
    loadImage(`${opts.base}/${entry.src}`),
  ]);
  const grid = sheet.grid;
  const straight = tailPose(grid, 0, 0).frames[0];
  const lengthTexels = sheet.rects[straight * 6 + 2];
  // The koi is 0.82 units long: the water is about 1.6 body lengths across on
  // its short side and 2.3 on its long side (with a rim of 0.075).
  const texelsPerUnit = lengthTexels / KOI_LENGTH;

  function tokens() {
    const dark =
      opts.mode === "dark" || (opts.mode === "auto" && darkQuery.matches);
    let input = opts.palette;
    if (input === "css") {
      const style = getComputedStyle(element);
      input = {};
      for (const name of ["surface", "content", "muted", "accent", "signal"])
        input[name] = style.getPropertyValue(`--${name}`).trim();
    }
    return { set: pickTokens(input, dark), dark };
  }

  // Layout: whole cells, each cell a whole number of device pixels.
  function layout() {
    const ratio = Math.min(devicePixelRatio || 1, 3);
    const cellDevice = Math.max(1, Math.round(opts.cell * ratio));
    const width = Math.max(
      8,
      Math.floor((element.clientWidth * ratio) / cellDevice),
    );
    const height = Math.max(
      8,
      Math.floor((element.clientHeight * ratio) / cellDevice),
    );
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${(width * cellDevice) / ratio}px`;
      canvas.style.height = `${(height * cellDevice) / ratio}px`;
    }
    return { width, height, ...fitPond(shape, width, height, 3) };
  }

  // The swim space of the koi: texels, with the left top of the rim box at 0.
  const toSwim = (x, y) => [
    (x - bounds[0]) * texelsPerUnit,
    (y - bounds[1]) * texelsPerUnit,
  ];
  const toUnit = (x, y) => [
    x / texelsPerUnit + bounds[0],
    y / texelsPerUnit + bounds[1],
  ];
  const info = manifest.info ?? {};
  const koi = createKoi({
    width: (bounds[2] - bounds[0]) * texelsPerUnit,
    height: (bounds[3] - bounds[1]) * texelsPerUnit,
    length: lengthTexels,
    behavior: info.behavior,
    seed: hashSeed(info.observed_on, info.total_contributions),
    pathSeed: opts.pathSeed ?? crypto.getRandomValues(new Uint32Array(1))[0],
    boundary: {
      distance: (x, y) => waterDistance(shape, ...toUnit(x, y)) * texelsPerUnit,
      center: toSwim(0, 0),
    },
  });

  const gl = canvas.getContext("webgl2", {
    antialias: false,
    alpha: true,
    premultipliedAlpha: true,
    powerPreference: "low-power",
    preserveDrawingBuffer: true,
  });
  const stats = { frames: 0, cpu: [], mode: gl ? "webgl2" : "fallback" };
  if (!gl) {
    const fallback = drawFallback(
      canvas,
      layout,
      shape,
      tokens,
      sheet,
      image,
      straight,
      texelsPerUnit,
    );
    const onChange = () => fallback();
    darkQuery.addEventListener("change", onChange);
    const resize = new ResizeObserver(onChange);
    resize.observe(element);
    return {
      canvas,
      stats,
      draw: fallback,
      get colors() {
        const { set, dark } = tokens();
        const pc = pondColors(set, dark);
        return POND_COLORS.map((name) => pc[name].map((v) => Math.round(v * 255)));
      },
      set(changes) {
        Object.assign(opts, changes);
        fallback();
      },
      feed() {},
      destroy() {
        resize.disconnect();
        darkQuery.removeEventListener("change", onChange);
        canvas.remove();
      },
    };
  }

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  const position = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  const names =
    "uRes uFit uRot uHarm uShape uWallInfo uStones uTones uStoneN uTheta0 uCol uSeason uFloat uSheet uRect uOff uMix uKoi uBody uPar uTime uRipples uFood uMouth";
  for (const name of names.split(" "))
    U[name] = gl.getUniformLocation(program, name);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
  for (const [key, value] of [
    [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
    [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ])
    gl.texParameteri(gl.TEXTURE_2D, key, value);
  image.close?.();
  gl.uniform1i(U.uSheet, 0);
  gl.uniform2f(U.uRot, Math.cos(shape.rotation), Math.sin(shape.rotation));
  gl.uniform2fv(U.uHarm, shapeData.harmonics);
  gl.uniform4f(U.uShape, shape.a, shape.b, shape.coping, shape.overhang);
  gl.uniform4f(
    U.uWallInfo,
    shape.wall,
    shape.course,
    shape.brick,
    shape.mortar,
  );
  gl.uniform4fv(U.uStones, shapeData.stones);
  const tones = new Float32Array(MAX_STONES);
  tones.set(shapeData.tones);
  gl.uniform4fv(U.uTones, tones);
  gl.uniform1i(U.uStoneN, shape.stones.length);
  gl.uniform1f(U.uTheta0, shape.theta0);

  let palette = null;
  let colors = null;
  function applyPalette() {
    const { set, dark } = tokens();
    palette = set;
    colors = pondColors(set, dark);
    gl.uniform3fv(U.uCol, pondColorUniform(colors));
  }
  applyPalette();

  // Motion: fixed steps, and the draw interpolates between the last two.
  const clock = createClock(1 / 60);
  let before = snapshot(koi.state);
  let time = 0;
  const ripples = new Float32Array(32);
  let rippleNext = 0;
  function addRipple(x, y, strength) {
    ripples.set([x, y, time * opts.waterSpeed, strength], rippleNext * 4);
    rippleNext = (rippleNext + 1) % 8;
  }
  function handleEvents() {
    for (const event of koi.drain()) {
      const s = koi.state;
      // A bite leaves a tiny ring at the pellet; the last bite a little more.
      if (event.type === "eat" || event.type === "bite")
        addRipple(...toUnit(event.x, event.y), event.type === "eat" ? 0.5 : 0.3);
      // A tail stroke near the surface leaves a small ring in the wake.
      else if (s.depth < 0.6)
        addRipple(
          ...toUnit(
            s.x - Math.cos(s.heading) * lengthTexels * 0.9,
            s.y - Math.sin(s.heading) * lengthTexels * 0.9,
          ),
          0.35 * event.strength * (1 - 0.6 * s.depth),
        );
    }
  }
  function advance(seconds) {
    if (!opts.fixedStep) {
      // The old motion: one variable step per frame, no interpolation.
      koi.step(seconds);
      time += Math.min(seconds, 0.25);
      before = snapshot(koi.state);
      handleEvents();
      return snapshot(koi.state);
    }
    const steps = clock.advance(seconds);
    for (let i = 0; i < steps; i++) {
      before = snapshot(koi.state);
      koi.step(clock.step);
      time += clock.step;
      handleEvents();
    }
    return blendPose(before, snapshot(koi.state), clock.alpha);
  }

  // Parallax: a spring follows the pointer and the scroll position.
  let spring = [
    { x: 0, v: 0 },
    { x: 0, v: 0 },
  ];
  let pointer = null;
  let scroll = 0;
  let rect = null;
  const measure = () => {
    rect = canvas.getBoundingClientRect();
    scroll = (rect.top + rect.height / 2 - innerHeight / 2) / innerHeight;
  };
  const onMove = (event) => {
    if (event.pointerType === "touch") return;
    if (!rect) measure();
    pointer = [
      (event.clientX - rect.left - rect.width / 2) / innerWidth,
      (event.clientY - rect.top - rect.height / 2) / innerHeight,
    ];
  };
  const onScroll = () => {
    rect = null;
  };
  addEventListener("pointermove", onMove, { passive: true });
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onScroll, { passive: true });
  const PARALLAX = 0.022; // units of offset for the deepest layer (the koi)
  function parallax(dt) {
    if (!opts.parallax || still()) return [0, 0];
    if (!rect) measure();
    const aim = parallaxAim(pointer, scroll);
    spring = spring.map((s, i) => springStep(s, aim[i], dt, 5));
    return [spring[0].x * PARALLAX, spring[1].x * PARALLAX];
  }

  let pose = snapshot(koi.state);
  let offset = [0, 0];
  function draw() {
    const view = layout();
    gl.viewport(0, 0, view.width, view.height);
    gl.uniform2f(U.uRes, view.width, view.height);
    gl.uniform3f(U.uFit, view.scale, view.cx, view.cy);
    let p = pose;
    if (still()) {
      // The still pose: the koi rests near the middle, a little turned.
      const c = toSwim(0.05, 0.02);
      p = {
        x: c[0],
        y: c[1],
        heading: -0.35,
        phase: 0,
        stroke: 0,
        bend: -0.25,
        depth: 0.25,
      };
    }
    const tail = tailPose(grid, p.phase, p.stroke);
    if (!opts.tailBlend) tail.phaseMix = 0;
    const rects = new Float32Array(16);
    const offs = new Float32Array(8);
    tail.frames.forEach((frame, i) => {
      const r = sheet.rects.slice(frame * 6, frame * 6 + 6);
      rects.set(r.slice(0, 4), i * 4);
      offs.set([r[4] - sheet.head[0], r[5] - sheet.head[1]], i * 2);
    });
    gl.uniform4fv(U.uRect, rects);
    gl.uniform2fv(U.uOff, offs);
    gl.uniform2f(U.uMix, tail.phaseMix, tail.strokeMix);
    const [kx, ky] = toUnit(p.x, p.y);
    gl.uniform4f(U.uKoi, kx, ky, Math.cos(p.heading), Math.sin(p.heading));
    gl.uniform3f(U.uBody, texelsPerUnit, p.bend / lengthTexels, p.depth);
    gl.uniform2f(U.uPar, offset[0], offset[1]);
    gl.uniform1f(U.uTime, still() ? 7.0 : time * opts.waterSpeed);
    gl.uniform4fv(U.uRipples, ripples);
    gl.uniform4fv(U.uFood, foodUniform(koi.state, lengthTexels, toUnit));
    const mouthAt = toUnit(
      p.x + Math.cos(p.heading) * MOUTH_AHEAD * lengthTexels,
      p.y + Math.sin(p.heading) * MOUTH_AHEAD * lengthTexels,
    );
    gl.uniform3f(U.uMouth, mouthAt[0], mouthAt[1], !still() && koi.state.mouth > 0 ? 1 : 0);
    gl.uniform1i(U.uSeason, seasonIndex(opts.season));
    gl.uniform4fv(
      U.uFloat,
      floaterUniform(
        floaters(
          opts.season,
          still() ? 7 : time * opts.waterSpeed,
          (x, y) => waterDistance(shape, x, y),
        ),
      ),
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.frames++;
  }

  // Draw on each screen refresh while the pond is on screen; above 90 Hz,
  // on each second refresh.
  let visible = false;
  let handle = 0;
  let last = 0;
  let interval = 16.7;
  let count = 0;
  function tick(now) {
    handle = 0;
    if (!visible || document.hidden || still()) return;
    const gap = last ? now - last : 0;
    if (last) interval += (Math.min(gap, 50) - interval) * 0.1;
    count++;
    if (interval >= 11 || count % 2 === 0) {
      const start = performance.now();
      const seconds = last ? (now - last) / 1000 : 0;
      last = now;
      pose = advance(seconds);
      offset = parallax(Math.min(seconds, 0.1));
      draw();
      if (stats.cpu.length < 600) stats.cpu.push(performance.now() - start);
    }
    handle = requestAnimationFrame(tick);
  }
  function wake() {
    last = 0;
    clock.reset();
    if (still()) draw();
    else if (visible && !handle) handle = requestAnimationFrame(tick);
  }
  const observer = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    stats.visible = visible;
    if (visible) wake();
  });
  observer.observe(canvas);
  const resize = new ResizeObserver(() => {
    rect = null;
    if (still() || !visible) draw();
  });
  resize.observe(element);
  const onVisibility = () => wake();
  document.addEventListener("visibilitychange", onVisibility);
  const onScheme = () => {
    applyPalette();
    draw();
  };
  darkQuery.addEventListener("change", onScheme);
  reduce.addEventListener("change", wake);

  function feed(x, y) {
    if (still() || waterDistance(shape, x, y) > -shape.overhang) return false;
    addRipple(x, y, 1);
    koi.feed(...toSwim(x, y));
    return true;
  }
  function onPointer(event) {
    const view = layout();
    const box = canvas.getBoundingClientRect();
    const cx = ((event.clientX - box.left) / box.width) * view.width;
    const cy = ((event.clientY - box.top) / box.height) * view.height;
    feed(
      (cx - view.cx) / view.scale + offset[0] * 0.4,
      (cy - view.cy) / view.scale + offset[1] * 0.4,
    );
  }
  canvas.addEventListener("pointerdown", onPointer);
  canvas.addEventListener("webglcontextlost", (event) =>
    event.preventDefault(),
  );

  draw();
  wake();
  return {
    canvas,
    gl,
    koi,
    shape,
    stats,
    draw,
    feed,
    get palette() {
      return palette;
    },
    /** The pond colors of the current palette, as [r, g, b] in 0..255. */
    get colors() {
      return POND_COLORS.map((name) =>
        colors[name].map((v) => Math.round(v * 255)),
      );
    },
    set(changes) {
      Object.assign(opts, changes);
      if (changes.label) canvas.setAttribute("aria-label", changes.label);
      applyPalette();
      draw();
      wake();
    },
    /**
     * The mouth for tests: the mouth point in units, open or not, and the canvas
     * cell (left top origin) of the dark notch that shows an open mouth.
     */
    get mouth() {
      const view = layout();
      const s = koi.state;
      const [x, y] = toUnit(
        s.x + Math.cos(s.heading) * MOUTH_AHEAD * lengthTexels,
        s.y + Math.sin(s.heading) * MOUTH_AHEAD * lengthTexels,
      );
      const c = 1 / view.scale;
      const nx = x - Math.cos(s.heading) * c * 1.5;
      const ny = y - Math.sin(s.heading) * c * 1.5;
      return {
        x,
        y,
        open: s.mouth > 0,
        notch: [Math.floor(nx * view.scale + view.cx), Math.floor(ny * view.scale + view.cy)],
      };
    },
    /** Advance the koi by `seconds` and draw, with no clock (for tests). */
    stepAndDraw(seconds) {
      pose = advance(seconds);
      draw();
    },
    destroy() {
      observer.disconnect();
      resize.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      darkQuery.removeEventListener("change", onScheme);
      reduce.removeEventListener("change", wake);
      removeEventListener("pointermove", onMove);
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", onScroll);
      if (handle) cancelAnimationFrame(handle);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    },
  };
}

// The food for the shader: x, y and radius in units, and the visibility. A piece
// fades in, and blinks faster in its last 2.5 s.
function foodUniform(state, lengthTexels, toUnit) {
  const out = new Float32Array(4 * MAX_FOOD);
  state.foods.slice(-MAX_FOOD).forEach((food, index) => {
    const age = state.time - food.born;
    const left = FOOD_LIFE - age;
    let visible = Math.min(1, age / 0.2);
    if (left < 2.5)
      visible *=
        0.25 +
        0.75 *
          (0.5 +
            0.5 *
              Math.cos(2 * Math.PI * (2 + (2.5 - left) * 1.6) * (2.5 - left)));
    if (left <= 0) visible = 0;
    const [x, y] = toUnit(food.x, food.y);
    out.set(
      [
        x,
        y,
        foodCells(food),
        Math.max(0, visible),
      ],
      index * 4,
    );
  });
  return out;
}

// Without WebGL2: one still frame on a 2D canvas, with the same outline, flat
// stones, pond colors and soft rim dither, computed on the CPU.
function drawFallback(
  canvas,
  layout,
  shape,
  tokens,
  sheet,
  image,
  frame,
  texelsPerUnit,
) {
  return function draw() {
    const view = layout();
    const ctx = canvas.getContext("2d");
    const { set, dark } = tokens();
    const pc = pondColors(set, dark);
    const col = (name) => pc[name].map((v) => Math.round(v * 255));
    const out = ctx.createImageData(view.width, view.height);
    // The koi, drawn on a scratch canvas at the pond scale, to read its pixels.
    const [sx, sy, w, h, ox, oy] = sheet.rects.slice(frame * 6, frame * 6 + 6);
    const kw = Math.max(1, Math.round((w / texelsPerUnit) * view.scale));
    const kh = Math.max(1, Math.round((h / texelsPerUnit) * view.scale));
    const scratch = document.createElement("canvas");
    scratch.width = kw;
    scratch.height = kh;
    const sctx = scratch.getContext("2d");
    sctx.imageSmoothingEnabled = false;
    sctx.drawImage(image, sx, sy, w, h, 0, 0, kw, kh);
    const koi = sctx.getImageData(0, 0, kw, kh).data;
    const kx0 = Math.round(
      view.cx + ((ox - sheet.head[0]) / texelsPerUnit + 0.2) * view.scale,
    );
    const ky0 = Math.round(
      view.cy + ((oy - sheet.head[1]) / texelsPerUnit) * view.scale,
    );
    const koiAlpha = (x, y) => {
      const kx = x - kx0;
      const ky = y - ky0;
      if (kx < 0 || ky < 0 || kx >= kw || ky >= kh) return 0;
      return koi[(ky * kw + kx) * 4 + 3];
    };
    const cell = 1 / view.scale;
    const L = [-0.6, -0.8];
    for (let y = 0; y < view.height; y++) {
      for (let x = 0; x < view.width; x++) {
        const t = bayer(x, view.height - 1 - y);
        const ux = (x + 0.5 - view.cx) / view.scale;
        const uy = (y + 0.5 - view.cy) / view.scale;
        const d = rimDistanceFast(shape, ux, uy);
        let color = null;
        if (d > 0) {
          if (rimDistanceFast(shape, ux - 0.016, uy - 0.026) < 0)
            color = col("ground");
        } else if (-d < shape.coping) {
          const theta = Math.atan2(uy, ux) - shape.rotation;
          const turn =
            (((theta - shape.theta0) % (2 * Math.PI)) + 2 * Math.PI) %
            (2 * Math.PI);
          const joint = shape.stones.some(
            (s) => Math.abs(turn - s.start) * 0.8 < shape.mortar,
          );
          if (joint) color = col("gap");
          else {
            const stone =
              shape.stones.find((s) => turn >= s.start && turn < s.end) ??
              shape.stones[0];
            color = col(stone.tone > 0 ? "stoneA" : "stoneB");
            // The 1 px edge: the outer edge faces out, the inner edge faces in.
            const r = Math.hypot(ux, uy) || 1;
            const lit = (ux * L[0] + uy * L[1]) / r;
            const edge = -d < cell ? lit : -d > shape.coping - cell ? -lit : 0;
            if (edge > 0.25) color = col("stoneHi");
            else if (edge < -0.25) color = col("stoneLo");
          }
        } else {
          const inWater = -d - shape.coping;
          const rim = 1 - inWater / 0.1;
          color = col(rim > 0 && rim * rim * 0.8 > t ? "deep" : "water");
          const a = koiAlpha(x, y);
          if (a > 128) {
            const i = ((y - ky0) * kw + (x - kx0)) * 4;
            const [r, g, b] = [koi[i], koi[i + 1], koi[i + 2]];
            const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
            const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
            color = col(
              chroma > 0.22 ? "koiSpot" : l > 0.55 ? "koiLight" : "koiMid",
            );
          } else if (
            Math.max(
              koiAlpha(x + 1, y),
              koiAlpha(x - 1, y),
              koiAlpha(x, y + 1),
              koiAlpha(x, y - 1),
            ) > 128
          )
            color = col("outline");
        }
        if (color) out.data.set([...color, 255], (y * view.width + x) * 4);
      }
    }
    ctx.putImageData(out, 0, 0);
  };
}

function rimDistanceFast(shape, x, y) {
  const c = Math.cos(shape.rotation);
  const s = Math.sin(shape.rotation);
  const px = x * c + y * s;
  const py = -x * s + y * c;
  const theta = Math.atan2(py, px);
  const ellipse =
    (shape.a * shape.b) /
    Math.hypot(shape.b * Math.cos(theta), shape.a * Math.sin(theta));
  let wave = 1;
  shape.harmonics.forEach(
    ([amp, phase], k) => (wave += amp * Math.cos((k + 1) * theta + phase)),
  );
  return Math.hypot(px, py) - ellipse * wave;
}

/** The 8x8 Bayer threshold in 0..1 of a cell, the same as the shader. */
export function bayer(x, y) {
  const bx = y & 7;
  const xy = bx ^ (x & 7);
  const m =
    ((xy & 1) << 5) |
    ((bx & 1) << 4) |
    ((xy & 2) << 2) |
    ((bx & 2) << 1) |
    ((xy & 4) >> 1) |
    ((bx & 4) >> 2);
  return (m + 0.5) / 64;
}
