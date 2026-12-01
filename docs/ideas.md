# The ideas of git-koi and where koi-grain uses them

This list comes from the README, the source code and the LICENSE of [git-koi](https://github.com/yalongwastaken/git-koi) at commit `3d2661c` (version 1.0.2, MIT, Anthony Yalong). koi-grain contains a copy of the git-koi library in `vendor/git-koi`, with three small changes that [NOTICE](../NOTICE) lists. The copy adds a free-swim pose and keeps the rest of the koi logic.

| # | git-koi idea | How koi-grain uses it |
|---|---|---|
| 1 | Collect a snapshot of a public GitHub account through the GitHub CLI. Only public data is read. | `koi-grain collect LOGIN` calls the git-koi collector. The snapshot goes into `web/snapshot.json`. |
| 2 | The languages color the koi. Each GitHub language color goes to the nearest koi pigment: red (beni), orange (orenji), yellow (ki), blue (ai), or black (sumi) for gray and colorless languages. | Unchanged. The baked frames show the pigments of the account. The page caption names the four largest language shares. |
| 3 | Language shares set the area of each pigment. Patches move toward the classic variety of the top pigment: red plates, black lightning, a netted blue back, or a netted yellow or orange coat. The second pigment adds spots or sides. The third tints the fin roots. | Unchanged, in the baked frames. |
| 4 | Six bodies: white (shiro), black (karasu), Asagi, tea (cha), gold (ogon) and platinum. Each body redraws the pigments in its palette and swaps a pigment that has the same color as the ground. Gold and platinum get a metal sheen. | `--body all` bakes the six bodies. The demo page has a body selector. |
| 5 | Contributions grow the koi. A young koi has a round head, large eyes, a slim body and short fins. It gets the adult shape at 1,500 contributions and adult size at 12,750. Colors are pale until 500 contributions. | Unchanged. The crop of each frame follows the size of the koi, so a larger koi makes a larger sprite sheet. |
| 6 | Streaks mark the koi. The current weekly streak fills a dithered part of the fin rims and tips with a streak color. The longest streak makes the colors more vivid and then adds gin-rin glints. | Unchanged. The dithered fin marks of git-koi match the dither look of the renderer. |
| 7 | The last day sets the behavior: deep rest (60 quiet days), rest (14 quiet days), surface feeding (first active day of the week), dart (a total milestone in the last 7 days, or the Sunday of a busy week), or cruise. | The behavior of the day sets the swim style of the motion model: speed, stroke rate, glide time, wander and depth. The caption shows the behavior. See [motion.md](motion.md). |
| 8 | Loops at 15 frames per second, with no jump from the last frame to the first. Strokes have a beat and a glide. Fins, tail lobes, whiskers and the mouth move. Deeper water tints the koi blue and makes it partly transparent. | Changed. The bake draws a grid of poses with the tail beat, strokes and fin motion of git-koi. The motion model picks strokes and glides at random (burst and coast), so the swim does not loop. The renderer tints, scales and shades the koi from its depth. |
| 9 | The pond can have any size from 256 by 256 pixels. A square pond gives round laps. A wide pond gives a new track each day: an oval or a figure eight, with loops and S-curves. | Replaced. The motion model moves the koi through a pond of the shape of the canvas, on a new random path each visit. The track does not repeat. |
| 10 | Deterministic output. After collection, git-koi reads no clock, does no I/O and changes no input. The account seed places the patches, so growth does not change the pattern. | The bake gives the same sheet for the same snapshot. This makes a nightly bake safe to commit. |
| 11 | Output as PNG, SVG, a looping GIF and a preview page. | Replaced. koi-grain writes an indexed sprite sheet of poses (lossless WebP) and a JSON manifest. The browser draws the frames with effects, which a GIF cannot do. |
| 12 | A GitHub Action refreshes the koi on a profile README each night. | Not used yet. A nightly workflow that runs `scripts/bake.sh` is the next step for the homepage. |
| 13 | A Rust library with a stable public API and public-boundary tests. | koi-grain contains a copy of the library from a pinned commit, with the free-swim changes. The crates.io release 1.0.2 does not have the pond module. |

## The ideas from grainrad.com

grainrad.com is a free browser tool by Alim. It has no license, so koi-grain copies no code, shader or asset from it. koi-grain uses only the concepts, which are public image-processing math:

1. Ordered dither with a Bayer matrix (effect `bayer`).
2. Dither with interleaved gradient noise into a two-color palette (effect `duotone`).
3. Halftone dots on a grid at 45 degrees, with the dot size from the brightness (effect `halftone`).
4. An ASCII ramp from a glyph atlas, with the cell color kept (effect `ascii`).
5. Film grain, vignette and a cell size control on all effects.
