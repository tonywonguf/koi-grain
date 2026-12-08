# The koi pond

The koi pond is a small framed pond for the About section of the personal site. The koi swims in water inside a ring of coping stones. The stones, the water and the koi use the same 8x8 Bayer dither and the same five season tokens as the rest of the site. A page mounts the pond with one call.

The OpenSpec change is `openspec/changes/koi-pond`. It gives the goals G1 to G5.

## Mount the pond on a page

### Files to copy

The site copies these files from this repository:

| From | To (example) | What |
|---|---|---|
| `dist/pond/pond-loader.js` | `/pond/pond-loader.js` | The loader, 229 bytes gzip. It has no imports. |
| `dist/pond/koi-pond.js` | `/pond/koi-pond.js` | The pond module, 15.5 KB gzip. It holds the motion model and the shader. |
| `web/koi/` | `/pond/koi/` | `koi.json`, the six `*-swim.webp` sheets, their `*-swim.json` files and the license files. The nightly workflow rebakes them each day. |

The pond loads one sheet (55 to 67 KB) for the body that you choose.

### The slot

Give the slot a size before the pond loads, so the page does not shift:

```html
<figure class="koi">
  <div id="koi-pond" style="width: 100%; aspect-ratio: 3 / 2"></div>
  <figcaption>This koi grows from my GitHub activity, rebuilt daily.</figcaption>
</figure>
<script type="module">
  import { lazyPond } from "/pond/pond-loader.js";
  const pond = lazyPond(document.getElementById("koi-pond"), {
    base: "/pond/koi",
    palette: "css", // reads --surface, --content, --muted, --accent, --signal
    mode: "auto",
  });
</script>
```

`lazyPond(element, options, src)` waits until the slot is within 300 px of the view. Then it imports `koi-pond.js` (from `src`, by default next to the loader) and calls `mountPond`. It returns a promise of the controller.

### Options of `mountPond(element, options)`

| Option | Default | Meaning |
|---|---|---|
| `palette` | `"css"` | `"css"` reads the custom properties `--surface`, `--content`, `--muted`, `--accent` and `--signal` from the element. Or give one token set `{surface, content, muted, accent, signal}` (hex or `rgb()`), or `{light: {...}, dark: {...}}`. A missing token comes from a default palette. |
| `mode` | `"auto"` | `"light"`, `"dark"`, or `"auto"` (follows `prefers-color-scheme`, and changes with it). |
| `base` | `"koi"` | The folder of `koi.json` and the sheets. |
| `body` | `"white"` | A baked body: `white`, `black`, `asagi`, `tea`, `gold`, `platinum`. |
| `cell` | `2` | The dither cell in CSS pixels. Use the cell size of the site background dither. Each cell is snapped to whole device pixels. |
| `seed` | fixed | The pond shape. The default seed gives the same pond on each visit. The koi path is new on each visit. |
| `parallax` | `true` | The depth parallax. It is always off with reduced motion. |
| `still` | reduced motion | `true` draws one still frame. |
| `label` | "A koi swims in a small stone pond." | The text alternative of the canvas (`role="img"`). |
| `waterSpeed` | `1` | The speed of the caustics and the ripples. `0` stops them. |
| `rim` | `0.15` | The depth of the coping stones in units. The site uses `0.075`. It does not change the random order, so the outline stays the same. |
| `season` | none | `"spring"`, `"summer"`, `"autumn"` or `"winter"` adds a seasonal detail: petals, a lily pad, leaves or a thin ice edge. |

### The controller

- `set({mode, palette, parallax, label, season, ...})` changes the options and draws again. The site toggle calls `pond.set({ mode: "dark" })`. After a season change with `palette: "css"`, call `pond.set({ season })` so that the pond reads the new tokens and draws the new detail.
- `colors` gives the pond colors of the current palette as `[r, g, b]` in 0..255, in the order of `POND_COLORS`.
- `feed(x, y)` drops food at a point in unit space. A click or a tap on the water does the same.
- `draw()` draws one frame. `destroy()` removes the canvas and all listeners.
- `stats` has the frame count, the CPU time of each frame and the mode (`webgl2` or `fallback`).

## How the pond looks (G1, G2)

### The shape

`web/pond-shape.js` makes the pond from a seed. The pond lives in unit space: the long semi-axis of the outer rim is 1, and y points down.

1. The outline is a polar curve: the radius of an ellipse (aspect 1.28 to 1.42, turned by up to 0.1 rad) times 1 plus five harmonics. The amplitudes have their own ranges (0.012 to 0.05 for the low ones, 0.004 to 0.01 for the highest). Each seed moves the outline 3 to 16 percent away from the ellipse, so the pond is never a plain oval.
2. The signed distance is the radial gap divided by the slope factor of the curve. A test compares it with the true distance to a fine polygon: the largest error near the rim is under 0.012 units. The shader uses the same formula, so the drawn water and the swim boundary of the koi agree.
3. The coping stones are laid by arc length on the middle line of the coping, so a stone on a tight bend is not shorter on the screen. Each stone has a random length (0.6 to 1.5 of the mean), depth (0.86 to 1.14), a small step past the rim, a skew of its inner edge, and a tone. The default pond has 16 stones. They close the ring with no gap.

### The layers, from the outside in (pass 7: clean pixel art)

1. Ground: transparent, so the page background shows. The stones throw a solid pixel drop shadow to the bottom right.
2. Coping stones: each stone is one flat color (two tones, by stone), with a 1 px highlight on the edge that faces the light (top left) and a 1 px shadow on the far edge. The corners are round. There is no noise or dither on the stones.
3. Joints: at least one cell between the stones, in a dark gap color.
4. Overhang shadow: the stones on the side of the light throw a hard shadow on the water below them.
5. Water: one flat dark color. Only near the rim, where the water is deeper, a soft Bayer dither goes to the deep color over 0.1 units.
6. Caustic glints and ripple rings: a few thin bright lines in slow moving patches, and 1-cell rings from meals and from the tail strokes in the wake of the koi.
7. The koi shadow on the pond floor: a solid copy of the koi in the deep color, down and right. It is nearer when the koi is deep.
8. The koi: one sample per cell (crisp), in 3 solid tones (light, mid and the spot color), with a 1 px outline. The koi is 0.82 units long (0.48 before pass 7).
9. The seasonal detail on the surface: 5 petals (spring), a big and a small lily pad with a flower (summer), 3 leaves (autumn), or a thin, patchy ice edge along the stones (winter). The floaters drift slowly on closed loops and stay in the water (`floaters` in `pond-frame.js`).
10. Food floats on top.

The koi swims in the water inside the stones and a little under them (the overhang, 0.035 units). The stones are drawn over the koi, so it can slip under the edge, as in a real pond.

### The pond colors

The canvas has one pixel per cell, and CSS scales it up with `image-rendering: pixelated`. Each opaque pixel is one of the 23 pond colors of `pondColors(tokens, dark)` in `pond-frame.js` (`POND_COLORS` gives the names). Each pond color is a token, or a mix of two tokens in OKLab:

- The three neutral tokens (surface, content, muted) are sorted by luminance into dark, mid and light, so the same code works in light and dark mode.
- The water is the dark token with a trace of the accent. The deep water is one clear step darker (1.3:1 or more), so the soft rim dither shows.
- The koi spot color is the one of accent and signal that shows best on the water (2.2:1 or more). The lily pad starts from the token nearest to green, the petals and leaves from the warmer token. A color that does not show on the water moves toward the light token until it does.
- The only dither is the soft rim band; it uses the standard 8x8 Bayer matrix (first row 0 32 8 40 2 34 10 42), the same as `bayer(x, y)` of `koi-pond.js`.

A component test checks the contrast gates of the pond colors in the 8 palettes of the site. The e2e test reads every pixel of the canvas and requires that each opaque pixel is a pond color, that the flat water is the largest share, and that each season draws its own detail.

## Parallax (G3)

Decision: keep it, small and on by default.

The pond has five depths. The stone rim does not move. The water surface moves by 0.4 of the offset, the submerged wall by 0.25 at the top to 0.85 at the bottom, the koi by 1.0 and its shadow on the bottom by 1.5. The offset follows the pointer (pointer devices only) and the place of the pond in the viewport (scroll), through a critically damped spring that settles in about 0.8 s. The largest offset is 0.022 units, about 2 cells in a 440 px slot.

Why it stays:

- Clarity: the rim, the caption and the layout never move. The koi moves by at most 2 cells, so the reader never loses it. The parallax makes the stones read as an edge above the water: the wall slides under the coping, and the koi shadow separates from the koi.
- Speed: it is three uniform offsets in the same shader pass. The draw time with parallax is 8.1 ms and without it 8.8 ms on SwiftShader, which is the same within noise. The page reads the slot position once per frame only after a scroll event.
- It is off with reduced motion and with `parallax: false`. Touch screens get the scroll part only.

What I did not build: device tilt (it needs a permission prompt on iOS), and a separate canvas per layer (more memory and more work for the compositor, for no visible gain).

## Smoother motion (G4)

### What changed

1. A fixed time step. The renderer advances the koi in whole steps of 1/60 s and draws a pose interpolated between the last two steps (`createClock`, `blendPose` in `web/pond-frame.js`). Before, each frame took one step of the frame gap, so the random draws, and with them the path, depended on the frame rate.
2. A tail blend. The sheet has 24 tail phases. Before, the renderer showed the nearest phase below the tail phase, so the tail held still for one to three frames and then jumped. Now the shader mixes the two nearest phases and the two nearest stroke levels (four frames).
3. Four samples per cell for the koi, so a koi that is smaller than its sheet does not shimmer.
4. Shorter wall reactions in a walled pond. The pond has no hidden margin, so the koi reacts to the edge later (0.55 of the rectangle distances) and uses the whole water.

The turn model did not change. In the pond, the largest heading step in one step of 1/60 s is 0.035 rad (the test limit is 0.07), and the U-turn rules are the same as in `docs/motion.md`.

### Measurements

`node tests/motion-bench.mjs` runs the same koi in the same pond for 60 s with the old frame logic and the new one, for four frame schedules.

| Frame schedule | Tail holds (frames with no tail change) | Tail phase error, RMS, in phase steps | Speed jitter |
|---|---|---|---|
| 60 Hz | 46.3 % -> 0 % | 0.58 -> 0 | 0.009 -> 0.009 |
| 60 Hz, 8 % dropped frames, 0.5 ms noise | 44.3 % -> 0 % | 0.58 -> 0 | 0.010 -> 0.010 |
| 30 fps phone, 5 % long frames, 3 ms noise | 11.7 % -> 0 % | 0.58 -> 0 | 0.018 -> 0.019 |
| 72 fps (a 144 Hz screen draws each second refresh) | 52.5 % -> 0 % | 0.58 -> 0 | 0.007 -> 0.008 |

Speed jitter is the mean change of the shown speed from one frame to the next, divided by the mean speed. It stays the same, so the interpolation adds no stutter.

The path at different frame rates, as the largest distance from the 60 Hz path in 20 s, in body lengths:

| Against 60 Hz | Old | New |
|---|---|---|
| 30 fps | 0 | 0 |
| 72 fps | 0.61 | 0 |
| 60 Hz with dropped frames | 0.73 | 0 |

The cost is one step of delay: the drawn pose is 16.7 ms behind the clock.

### Frame time

`node tests/pond-perf.mjs` mounts the old renderer (`mountKoi`, bayer effect) and the pond in the same 440 x 293 CSS slot in headless Chromium. A one-pixel read after each draw makes the time include the GPU. SwiftShader is a CPU renderer; it stands in for a weak phone GPU. `POND_GPU=1` uses the real GPU (AMD RX 5600 XT, ANGLE Vulkan).

| Renderer | Canvas at 1x | SwiftShader 1x | SwiftShader 3x | GPU 1x | GPU 3x |
|---|---|---|---|---|---|
| Old renderer | 440 x 293 | 34 to 55 ms | 141 to 147 ms | 0.56 ms | 0.44 ms |
| Pond | 220 x 146 | 8.8 ms | 8.5 to 9.5 ms | 0.54 ms | 0.50 ms |

The pond canvas has one pixel per cell, so its size does not grow with the device pixel ratio. On SwiftShader, the old renderer drew 102 frames in 4 s at 1x (frame gap p95 50 ms) and 28 at 3x (p95 217 to 267 ms). The pond drew 236 to 239 frames in 4 s at both ratios (p95 16.8 ms). The GPU times are close to the cost of the pixel read itself.

Pass 7 (pixel-art pond), same method, the median of 3 runs of 60 draws, SwiftShader, the summer detail on:

| Slot | Canvas (cells) | Pass 6 pond | Pass 7 pond |
|---|---|---|---|
| Phone, 343 CSS px, DPR 3 | old: 114 x 84 (3 px cells); new: 171 x 126 (2 px cells) | 3.3 ms | 8.5 ms |
| Desktop, 725 CSS px, DPR 1 | 241 x 177 (3 px cells) | 11.1 ms | 12.9 ms |

At the same canvas size the new shader costs about 17 % more (the koi outline takes 5 samples per cell). The site uses 2 px cells on a phone, so the phone pond has 2.25 times more cells. Both stay under one 60 Hz frame on the CPU renderer.

## Speed and fallbacks (G5)

- Size: `dist/pond/koi-pond.js` is 32.2 KB, 14.0 KB gzip. The loader is 229 bytes gzip. `scripts/build-pond.mjs` fails at 30 KB gzip.
- Lazy: the loader imports the module only near the view. The e2e test checks that no module and no sheet loads before that.
- Pause: the loop runs only while the canvas is on screen and the tab is visible. The koi does not swim while nobody sees it.
- Reduced motion: one still frame, no loop, no parallax, no food.
- No WebGL2: one still frame on a 2D canvas, with the same outline, stone joints, palette and Bayer matrix, computed on the CPU.
- Phones: each cell is a whole number of device pixels, and a tap feeds the koi.

## Tests

| Layer | Command | What it checks |
|---|---|---|
| Component | `node --test tests/*.test.mjs` | `tests/pond.test.mjs`: the shape (stable, oblong, irregular, harmonic ranges), the stones (closed ring, varied lengths, laid by arc length, lookup), the signed distance (sign, accuracy), the fit, the uniform packing, the palette parse and order, the clock, the pose blend, the tail pose, the spring, the parallax aim, the Bayer matrix, and the koi in the stone pond (stays in the water, smooth, uses the pond, no sliding, food, resize, same path at any frame rate). The old motion tests still pass. |
| End to end | `node tests/pond-e2e.mjs [SHOT_DIR]` (and `POND_SRC=dist` for the build) | Lazy load, palette-only pixels in light and dark, mode switch, the swim and the pause off screen and in a hidden tab, reduced motion, the no-WebGL2 fallback, parallax (deep layers move, rim does not), feeding, a phone, destroy. |
| Mutation | see below | The changed logic. |

Screenshots: `node tests/pond-shots.mjs OUT_DIR` writes light and dark, desktop and phone.

The demo page is `web/pond.html`. Serve `web/` with a static server and open `pond.html`. `?mode=dark`, `?cell=3`, `?seed=5`, `?parallax=off`, `?blend=off` and `?fixed=off` change it.

### Mutation run

Tool: `mt-run.mjs` of the mutation-testing skill, with classic operator mutants. Scope: all of `web/pond-shape.js` and `web/pond-frame.js`, and the lines of `web/koi-motion.js` that this change added or changed (206 mutants). Test command: `node --test tests/pond.test.mjs tests/motion.test.mjs`.

| Run | Killed | Score |
|---|---|---|
| First run | 166 of 206 | 80.6 % |
| After 8 new tests for the gaps (stone arc lengths, outline formula, slope factor, joint lookup, edge return, turned pond, luminance weights, rectangle distance) | 179 of 206 | 86.9 % |

The 27 survivors:

| Group | Mutants | Reason |
|---|---|---|
| Equivalent | `pond-shape.js`: `??` to `\|\|` for the aspect; `<` to `<=` in the box loop (angle 2 pi is angle 0), in the arc search (the next value is undefined, or the two values are equal), in the stone loop and its fallback (the last stone always ends at 2 pi). `pond-frame.js`: `<=` at 0.04045 in the luminance (both branches give the same value), `??` to `\|\|` for token sets and colors (objects and arrays are always truthy), `<=` for a zero rest of the clock, `>=` at an exact stroke level (mix 0 of the next level and mix 1 of this level are the same frame). `koi-motion.js`: `??` to `\|\|` for the boundary, `>=` to `>` at an exact gap, `>` to `>=` before a normal that is multiplied by zero. | The program behaves the same. |
| Not important | `koi-motion.js`: no normalization of the gradient (its length is already about 1), one more loop pass in the edge return and in the random point search. | Tuning only. |
| Old code, only indented | `koi-motion.js`: five changes in the rectangle path (the head push and the hard position limits) that this change moved into an `else` branch without a change. | The old suite does not reach them; `docs/motion.md` gives the same reason for the position limits. |
| Gap, follow-up | `koi-motion.js`: the sign of the head push in a walled pond (2 mutants). | The look-ahead push and the U-turn keep the koi in the water without it, so no test fails. A follow-up task tests the head push alone. |
