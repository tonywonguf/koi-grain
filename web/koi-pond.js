// koi-pond: the git-koi koi in a small stone pond, drawn in the palette and the
// 8x8 Bayer dither of the page that holds it.
//
// One WebGL2 fragment pass draws the ground shadow, the coping stones with their
// mortar, the overhang shadow, the submerged brick wall, the water, the koi and
// its shadow. The canvas has one pixel per dither cell, and CSS scales it up
// with sharp edges. Each opaque pixel is one of the five palette tokens.
// docs/pond.md gives the design, the mount API and the measurements.

import { FOOD_LIFE, MAX_FOOD, createKoi, hashSeed } from "./koi-motion.js";
import {
  MAX_STONES,
  fitPond,
  pondShape,
  rimBounds,
  shapeUniforms,
  waterDistance,
} from "./pond-shape.js";
import {
  blendPose,
  createClock,
  paletteUniform,
  parallaxAim,
  pickTokens,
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
uniform vec2 uRes;        // canvas size in cells
uniform vec3 uFit;        // cells per unit, cell x and y of the unit origin
uniform vec2 uRot;        // cos, sin of the pond rotation
uniform vec2 uHarm[5];    // outline harmonics: amplitude, phase
uniform vec4 uShape;      // a, b, coping depth, overhang
uniform vec4 uWallInfo;   // wall band, course height, brick length, mortar width
uniform vec4 uStones[${MAX_STONES}]; // start angle, depth, outer, skew
uniform vec4 uTones[${MAX_STONES / 4}];
uniform int uStoneN;
uniform float uTheta0;
uniform vec3 uTok[5];     // dark, mid, light, accent, signal
uniform vec3 uLift;       // stone tone base, stone tone spread, water lift
uniform sampler2D uSheet;
uniform vec4 uRect[4];    // the four tail frames: sheet x, y, width, height
uniform vec2 uOff[4];     // the left top corner of each frame, from the head
uniform vec2 uMix;        // phase share, stroke share
uniform vec4 uKoi;        // head x, y (unit), cos, sin of the heading
uniform vec3 uBody;       // texels per unit, body curvature per texel, depth
uniform vec2 uPar;        // parallax offset of the deepest layer, in units
uniform float uTime;
uniform vec4 uRipples[8]; // x, y (unit), start time, strength
uniform vec4 uFood[3];    // x, y (unit), radius (unit), visibility
out vec4 outColor;

float T;   // the Bayer threshold of this cell
float T2;  // a second, shifted threshold for layer choices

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

// The neutral ramp dark - mid - light, dithered.
vec3 ramp(float v) {
  v = clamp(v, 0.0, 1.0) * 2.0;
  float i = floor(v);
  int k = int(i) + (v - i > T ? 1 : 0);
  return uTok[min(k, 2)];
}
vec3 pair(int a, int b, float t) { return clamp(t, 0.0, 1.0) > T ? uTok[b] : uTok[a]; }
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
// The koi at a unit point: the four tail frames, mixed, premultiplied.
vec4 koiSample(vec2 u) {
  vec2 d = (u - uKoi.xy) * uBody.x;
  vec2 local = vec2(d.x * uKoi.z + d.y * uKoi.w, -d.x * uKoi.w + d.y * uKoi.z);
  local = unbend(local / (1.0 - 0.14 * uBody.z));
  vec4 a = mix(texel(0, floor(local - uOff[0])), texel(1, floor(local - uOff[1])), uMix.x);
  vec4 b = mix(texel(2, floor(local - uOff[2])), texel(3, floor(local - uOff[3])), uMix.x);
  return mix(a, b, uMix.y);
}
// Four samples per cell, so a koi smaller than its sheet does not shimmer.
vec4 koiAt(vec2 u, float cell) {
  if (length(u - uKoi.xy) * uBody.x > 200.0) return vec4(0.0);
  float h = cell * 0.25;
  vec4 c = koiSample(u + vec2(-h, -h)) + koiSample(u + vec2(h, -h))
         + koiSample(u + vec2(-h, h)) + koiSample(u + vec2(h, h));
  return c * 0.25;
}
// The koi colors go to the palette: the strong colors to signal (warm) or
// accent (cool), the rest to the neutral ramp by lightness.
vec3 koiInk(vec3 k) {
  float chroma = max(k.r, max(k.g, k.b)) - min(k.r, min(k.g, k.b));
  if (smoothstep(0.16, 0.4, chroma) > T) return k.r >= k.b ? uTok[4] : uTok[3];
  // The dark marks go to the mid token, so they stay apart from dark water.
  return ramp(0.5 + 0.5 * smoothstep(0.1, 0.8, luma(k)));
}

float caustic(vec2 p) {
  float t = uTime;
  float n = noise(p * 7.0 + vec2(t * 0.11, t * 0.07)) * 0.65
          + noise(p * 17.0 - vec2(t * 0.09, -t * 0.13)) * 0.35;
  return pow(1.0 - abs(sin(n * 9.0 + t * 0.45)), 11.0);
}

vec3 ripple(vec2 p) {
  vec2 push = vec2(0.0);
  float ring = 0.0;
  for (int i = 0; i < 8; i++) {
    vec4 r = uRipples[i];
    float age = uTime - r.z;
    if (r.w <= 0.0 || age < 0.0 || age > 3.0) continue;
    vec2 d = p - r.xy;
    float dist = length(d) + 1e-4;
    float band = exp(-pow((dist - age * 0.32) / 0.06, 2.0)) * exp(-age * 1.3) * r.w;
    float wave = sin(dist * 80.0 - age * 9.0);
    push += d / dist * wave * band * 0.012;
    ring += max(wave, 0.0) * band;
  }
  return vec3(push, ring);
}

void main() {
  ivec2 ic = ivec2(gl_FragCoord.xy);
  T = bayer8(ic);
  T2 = bayer8(ic + ivec2(3, 5));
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

  // 1. Ground outside the stones: transparent, with a dithered drop shadow.
  if (q < 0.0) {
    float ds = outline(u - vec2(0.022, 0.034)).x - 0.004;
    float shade = 0.5 * smoothstep(0.012, -0.012, ds);
    outColor = shade > T ? vec4(uTok[0], 1.0) : vec4(0.0);
    return;
  }

  // 2. A coping stone, or the mortar between two stones.
  if (q < depth) {
    if (joint < mortar * 0.5) {
      outColor = vec4(ramp(0.22 + 0.1 * noise(u * 60.0)), 1.0);
      return;
    }
    vec2 n = vec2(cos(o.y), sin(o.y));
    n = vec2(n.x * uRot.x - n.y * uRot.y, n.x * uRot.y + n.y * uRot.x); // outward
    vec2 tangent = vec2(-n.y, n.x);
    float eOut = q, eIn = depth - q, eJoint = joint - mortar * 0.5;
    // Round the corners of each stone: a corner cell outside the round is mortar.
    float corner = max(0.018, cell * 2.2);
    float side = min(eOut, eIn);
    if (eJoint < corner && side < corner && length(vec2(corner - eJoint, corner - side)) > corner) {
      outColor = side == eOut ? vec4(0.0) : vec4(ramp(0.2), 1.0);
      return;
    }
    float e = min(eOut, min(eIn, eJoint));
    vec2 facing = e == eOut ? n : e == eIn ? -n : (t - st.x < s1 - t ? -tangent : tangent);
    float bevelWidth = max(0.022, cell * 1.6);
    float bevel = 1.0 - smoothstep(0.0, bevelWidth, e);
    float tone = uTones[stone / 4][stone % 4];
    float wear = noise(u * 13.0 + float(stone) * 7.1) - 0.5;
    float grain = noise(u * 70.0) - 0.5;
    float v = uLift.x + uLift.y * tone + 0.42 * dot(facing, L) * bevel + 0.16 * wear + 0.1 * grain;
    // A soft contact shadow where a stone meets its neighbours.
    v -= 0.18 * (1.0 - smoothstep(0.0, mortar * 1.6, eJoint));
    outColor = vec4(ramp(v), 1.0);
    return;
  }

  // 3. The water, with the submerged wall, the koi and its shadow.
  float inWater = q - depth;           // distance in from the inner edge of the stones
  vec3 rip = ripple(u);
  vec2 surf = u + rip.xy;
  float ca = caustic(surf - uPar * 0.4);
  // The wall goes down below the stones: deeper courses shift more (parallax)
  // and fade into the water.
  float wallShare = 0.0;
  float wallValue = 0.0;
  if (inWater < uWallInfo.x) {
    float k = inWater / uWallInfo.x;
    vec2 wp = surf - uPar * (0.25 + 0.6 * k);
    vec3 ow = outline(wp);
    float tw = mod(ow.y - uTheta0, TAU);
    float down = max(0.0, st.z - ow.x - depth);
    float course = floor(down / uWallInfo.y);
    float along = tw * (ow.z - uShape.z) / uWallInfo.z + 0.5 * mod(course, 2.0);
    // Bricks of at least 4 x 9 cells, with joints of one cell.
    float courseH = max(uWallInfo.y, cell * 4.0);
    float brickL = max(uWallInfo.z, cell * 9.0);
    course = floor(down / courseH);
    along = tw * (ow.z - uShape.z) / brickL + 0.5 * mod(course, 2.0);
    bool line = fract(down / courseH) * courseH < cell ||
                fract(along) * brickL < cell;
    wallShare = 1.0 - smoothstep(0.3, 1.0, k);
    wallValue = line ? 0.1 : 0.46 - 0.22 * k + 0.16 * (hash(vec2(course, floor(along))) - 0.5);
  }
  float deep = smoothstep(0.0, 0.42, inWater);
  float ao = 1.0 - smoothstep(0.0, 0.05, inWater);
  float overhang = smoothstep(-0.004, 0.02, outline(u + L * 0.05).x + uShape.z);
  vec4 koiShadow = koiAt(surf - uPar * 1.5 - vec2(0.03, 0.045) * (1.0 - 0.6 * uBody.z), cell);
  float w = uLift.z + 0.3 - 0.3 * deep + 0.55 * ca + 0.5 * rip.z
            - 0.3 * ao - 0.26 * overhang - 0.4 * koiShadow.a;
  vec3 color = pair(0, 3, w);
  if (ca > 0.82 && w > 0.62) color = pair(3, 2, (ca - 0.82) * 3.0);
  if (wallShare > T2) color = ramp(wallValue - 0.25 * overhang);

  vec4 koi = koiAt(surf - uPar, cell);
  if (koi.a * (1.0 - 0.5 * uBody.z) > T2 && koi.a > 0.02) {
    vec3 k = koi.rgb / koi.a;
    color = koiInk(k);
    // A deep koi is tinted by the water: some cells take the water color.
    if (uBody.z * 0.55 > fract(T + 0.37)) color = pair(0, 3, w);
  }

  // Food floats on the surface, above the koi.
  for (int i = 0; i < 3; i++) {
    vec4 fd = uFood[i];
    if (fd.w <= 0.0) continue;
    float dist = length(u - uPar * 0.4 - fd.xy);
    float r = max(fd.z, cell * 0.9);
    if (dist < r && fd.w > T) color = uTok[4];
    else if (dist < r + cell && fd.w > T) color = uTok[0];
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

/** The koi length in units (the long semi-axis of the rim is 1). */
const KOI_LENGTH = 0.48;
/** The radius of a food pellet, in body lengths. */
const FOOD_RADIUS = 0.03;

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
 *   parallax: true or false (default true; always off for reduced motion)
 *   still: true forces one still frame (default: prefers-reduced-motion)
 *   label: the text alternative of the canvas
 *   waterSpeed: the speed of the caustics and ripples (default 1; 0 stops them)
 *   tailBlend, fixedStep: true (default); false only to measure the old motion
 * Returns a controller: set({palette, mode, body, parallax}), feed(x, y) in unit
 * space, draw(), stats, destroy().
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

  const shape = pondShape(opts.seed ?? hashSeed("koi-pond", "tonywonguf"));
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
  // The koi is 0.48 units long: the water is about 2.5 body lengths across on
  // its short side and 3.6 on its long side.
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
    "uRes uFit uRot uHarm uShape uWallInfo uStones uTones uStoneN uTheta0 uTok uLift uSheet uRect uOff uMix uKoi uBody uPar uTime uRipples uFood";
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
  function applyPalette() {
    const { set, dark } = tokens();
    palette = set;
    gl.uniform3fv(U.uTok, paletteUniform(set));
    // Stones are light against a light page and mid-gray on a dark one.
    gl.uniform3f(
      U.uLift,
      dark ? 0.5 : 0.6,
      dark ? 0.16 : 0.2,
      dark ? 0.08 : 0.04,
    );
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
      if (event.type === "eat") addRipple(...toUnit(event.x, event.y), 0.9);
      else if (s.depth < 0.45)
        addRipple(
          ...toUnit(
            s.x - Math.cos(s.heading) * lengthTexels * 0.85,
            s.y - Math.sin(s.heading) * lengthTexels * 0.85,
          ),
          0.3 * event.strength * (1 - s.depth),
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
    set(changes) {
      Object.assign(opts, changes);
      if (changes.label) canvas.setAttribute("aria-label", changes.label);
      applyPalette();
      draw();
      wake();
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
        FOOD_RADIUS * KOI_LENGTH,
        Math.max(0, visible),
      ],
      index * 4,
    );
  });
  return out;
}

// Without WebGL2: one still frame on a 2D canvas, with the same outline, stone
// joints, palette and Bayer dither, computed on the CPU.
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
    const order = paletteUniform(tokens().set);
    const tok = (i) => [
      order[i * 3] * 255,
      order[i * 3 + 1] * 255,
      order[i * 3 + 2] * 255,
    ];
    const out = ctx.createImageData(view.width, view.height);
    // The koi, drawn small on a scratch canvas, to read its pixels.
    const [sx, sy, w, h, ox, oy] = sheet.rects.slice(frame * 6, frame * 6 + 6);
    const kw = Math.max(1, Math.round((w / texelsPerUnit) * view.scale));
    const kh = Math.max(1, Math.round((h / texelsPerUnit) * view.scale));
    const scratch = document.createElement("canvas");
    scratch.width = kw;
    scratch.height = kh;
    const sctx = scratch.getContext("2d");
    sctx.drawImage(image, sx, sy, w, h, 0, 0, kw, kh);
    const koi = sctx.getImageData(0, 0, kw, kh).data;
    const kx0 = Math.round(
      view.cx + ((ox - sheet.head[0]) / texelsPerUnit + 0.1) * view.scale,
    );
    const ky0 = Math.round(
      view.cy + ((oy - sheet.head[1]) / texelsPerUnit) * view.scale,
    );
    for (let y = 0; y < view.height; y++) {
      for (let x = 0; x < view.width; x++) {
        const t = bayer(x, view.height - 1 - y);
        const ux = (x + 0.5 - view.cx) / view.scale;
        const uy = (y + 0.5 - view.cy) / view.scale;
        const d = rimDistanceFast(shape, ux, uy);
        let color = null;
        if (d > 0) {
          const ds = rimDistanceFast(shape, ux - 0.022, uy - 0.034);
          if (ds < 0 && t < 0.5) color = tok(0);
        } else if (-d < shape.coping) {
          const theta = Math.atan2(uy, ux) - shape.rotation;
          const turn =
            (((theta - shape.theta0) % (2 * Math.PI)) + 2 * Math.PI) %
            (2 * Math.PI);
          const joint = shape.stones.some(
            (s) => Math.abs(turn - s.start) * 0.8 < shape.mortar,
          );
          const v = joint
            ? 0.22
            : 0.7 - 0.25 * Math.max(0, -d / shape.coping - 0.7);
          color = tok(rampIndex(v, t));
        } else {
          const inWater = -d - shape.coping;
          const v =
            0.38 -
            0.34 * Math.min(1, inWater / 0.42) -
            0.3 * Math.max(0, 1 - inWater / 0.05);
          color = tok(v > t ? 3 : 0);
          const kx = x - kx0;
          const ky = y - ky0;
          if (kx >= 0 && ky >= 0 && kx < kw && ky < kh) {
            const i = (ky * kw + kx) * 4;
            if (koi[i + 3] > 128) {
              const [r, g, b] = [koi[i], koi[i + 1], koi[i + 2]];
              const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
              const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
              color =
                chroma > 0.3 && t < 0.8
                  ? tok(r >= b ? 4 : 3)
                  : tok(rampIndex(l, t));
            }
          }
        }
        if (color) out.data.set([...color, 255], (y * view.width + x) * 4);
      }
    }
    ctx.putImageData(out, 0, 0);
  };
}

function rampIndex(v, t) {
  const s = Math.min(1, Math.max(0, v)) * 2;
  const i = Math.floor(s);
  return Math.min(2, i + (s - i > t ? 1 : 0));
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
