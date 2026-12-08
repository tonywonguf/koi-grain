# Proposal

## Why

The new personal site (task a4955d03, decisions D24 and D26) shows the koi in a small framed pond in the About section. The current renderer fills a rectangle with water and uses its own colors. The site needs a pond with a real stone rim, drawn with the same 8x8 Bayer dither and the same five season tokens as the rest of the site. The koi motion also has small steps that a viewer can see: the tail pose jumps between 24 baked phases, and the path depends on the frame rate.

## What Changes

- A new module `web/koi-pond.js` with `mountPond(element, options)`. It draws an irregular oblong pond with coping stones, mortar, a submerged wall, water depth and the koi, in one WebGL2 pass at the resolution of the dither cell.
- A new pure module `web/pond-shape.js`: the seeded pond outline, its signed distance, and the coping stones.
- A new pure module `web/pond-frame.js`: the palette parse and order, the fixed-step clock with interpolation, the tail pose blend and the parallax spring.
- `web/koi-motion.js` accepts an optional boundary (a signed distance function), so the koi swims in any star-shaped pond and not only in a rectangle. The rectangle path stays the same.
- A build script that writes `dist/pond/koi-pond.js` (one minified file) and a small loader.
- A demo page, component tests, a Playwright e2e test, motion measurements and a mutation run.

## Capabilities

### New Capabilities
- `koi-pond`: a self-contained, palette-driven koi pond that a page mounts with one call.

### Modified Capabilities

## Impact

- New files in `web/`, `dist/pond/`, `scripts/`, `tests/` and `docs/`.
- `web/koi-motion.js` gets an optional boundary. The existing tests must still pass.
- The site (tonywonguf.github.io, branch claude/site-v3) copies `dist/pond/` and `web/koi/` and calls `mountPond`.
