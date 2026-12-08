# Design

## Context

koi-grain bakes a pose sheet of the koi in Rust and draws it in a WebGL2 shader. `koi-motion.js` moves the koi in a rectangle with hidden margins. The site gives five season tokens per mode: surface, content, muted, accent and signal.

## Goals / Non-Goals

**Goals:**
- G1 A stone pond with care: an irregular oblong outline, coping stones of varied size, mortar, an overhang shadow, a submerged wall, and water depth.
- G2 One dither look: every pixel is a palette token or transparent, chosen by the 8x8 Bayer threshold, in light and dark.
- G3 Parallax: evaluate, build only if it helps, write the decision.
- G4 Smoother motion, measured before and after.
- G5 Speed: under 30 KB gzip, lazy, pause off screen, reduced motion still, no-WebGL2 fallback, phones.

**Non-Goals:**
- No change to the bake or the sprite sheet.
- No change to the existing `mountKoi` page behavior.

## Decisions

1. The canvas has one pixel per dither cell, and CSS scales it up with `image-rendering: pixelated`. This makes the dither crisp and cuts the shader work by the square of the cell size.
2. The shape is a polar outline: an ellipse radius times 1 plus four small harmonics. The signed distance is the radial gap divided by the slope factor. JS and GLSL use the same formula, so the koi boundary and the drawn water agree.
3. The stones are angle intervals of random arc length. Each stone has its own depth, tone and skew. The shader finds the stone by a short loop over at most 48 bounds.
4. Color: each material is made from palette tokens. The final step takes the two palette tokens nearest to the color, and the Bayer threshold picks one. Outside the pond the pixel is transparent, and the ground shadow is a Bayer alpha.
5. The koi swims in the region inside the coping, which reaches a little under the stones. The stones are drawn over the koi, so the koi can hide under the overhang, as in a real pond.
6. The motion model gets an optional `boundary` (signed distance and center). The rectangle code path stays as it is.
7. Fixed step 1/60 s with an accumulator. The renderer draws the state interpolated between the last two steps. The tail blends the two nearest phase frames and the two nearest stroke levels (4 texel fetches).
8. Parallax: a critically damped spring follows the pointer and the scroll position. The rim does not move. The water, the koi and the shadow move by growing amounts, at most 1.5 percent of the pond size.

## Risks / Trade-offs

- A crossfade of pixel art can look soft. The dither hides this, and the e2e screenshots check it.
- Tokens with low contrast make the pond flat. The pond takes its contrast from the order of the tokens by lightness, not from their names.
- The approximate signed distance is not exact for strong harmonics. The amplitudes are small, and a test checks that the gradient points out.
