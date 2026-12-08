# koi-grain

koi-grain shows a [git-koi](https://github.com/yalongwastaken/git-koi) in a web page, with grain and dither effects. git-koi draws a pixel-art koi from the public activity of a GitHub account. The languages of the account color the koi, the contributions grow it, the streaks mark it, and the last day sets how it swims. koi-grain puts that koi in an animated pond, where it swims on a smooth random path that does not repeat, and draws the pond through one of five effects: pixel, bayer, duotone, halftone and ascii. The look of the effects comes from the concepts of [grainrad.com](https://grainrad.com).

[docs/ideas.md](docs/ideas.md) lists each idea of git-koi and where koi-grain uses it. [docs/pond.md](docs/pond.md) gives the koi pond for the personal site: a stone pond in the palette and the Bayer dither of the page, with its mount API, its decisions and its measurements. [docs/motion.md](docs/motion.md) gives the motion model, its research and its measurements.

## How it works

The work has three parts:

1. The bake runs at build time, in Rust. The `koi-grain` command calls a modified copy of the git-koi library in `vendor/git-koi`. git-koi derives the koi from an account snapshot. The bake then draws a grid of 96 poses with the head at the center, facing right: 24 phases of the tail beat and 4 stroke levels. The poses are straight. The shader adds the body bend. It crops each pose to the koi, packs the crops into one sprite sheet, and reduces the colors to 15. The output is a lossless WebP sheet and a JSON manifest for each body.
2. The motion model runs in the browser, in `koi-motion.js`. It moves the koi on a path with a random turn rate, slow meanders, wall avoidance, burst-and-coast speed and a gentle current. At the pond edge, the koi makes a U-turn and pushes off into open water. The pond is larger than the visible area, so the koi can turn partly out of sight and never stops in a corner. The personality of the koi comes from the account and the day. The path is new on each visit.
3. The renderer runs in the browser, in JavaScript and WebGL2. For each frame, it mixes the two poses at the tail phase that are nearest to the stroke of the koi. It curves the body on a circular arc for the bend, and turns the koi to its heading. The shader makes water with caustics, the shadow of the koi, ripples, the food, the effect, film grain and a vignette. It draws in one fragment shader pass.

### Why this language and this renderer

The decision comes from measurements:

| Option | Measurement | Result |
|---|---|---|
| git-koi in WebAssembly, frames drawn live in the browser | One frame takes 44 to 63 ms to draw natively on a laptop CPU (`koi-grain bench`). The gzip size of the wasm file is 111 KB. | Rejected. The browser has 66 ms for each frame at 15 fps, and a phone is slower than a laptop. |
| Frames baked in Rust, effects in a WebGL2 shader | The JavaScript is 12.5 KB gzip (renderer and motion model). One sheet is 108 to 132 KB. One draw takes 0.42 ms on an AMD RX 5600 XT, and 47 ms on SwiftShader (a CPU renderer). | Selected. The CPU does almost no work for each frame. |
| Effects on a 2D canvas (CPU) | Dither, halftone and ASCII need work for each pixel on the main thread. | Rejected for animation. The 2D canvas is the fallback for a browser without WebGL2. It shows the still koi with no effects. |

Rust is the language of git-koi, so the bake calls the library directly and keeps the output deterministic. WebGL2 is in all current browsers. WebGPU is not, and the effects do not need compute shaders.

A sheet in lossless WebP is 3 times smaller than the same sheet in an 8-bit PNG.

A baked loop from git-koi repeats after some seconds, and it bakes each heading as a new frame. The pose grid keeps the body art of git-koi, and the browser adds the path. Thus the koi never repeats, and the sheet does not grow with the length of the swim.

## Usage

### Requirements

- Rust 1.88 or later, for the bake.
- The GitHub CLI (`gh`), logged in, for `koi-grain collect`.
- ImageMagick (`magick`), for the WebP step. Without it, the sheets stay PNG and the page loads them.
- `jq`, for the manifest step of `scripts/bake.sh`.

### Make the koi of an account

1. Collect the public snapshot of the account:

   ```sh
   cargo run --release -- collect tonywonguf > web/snapshot.json
   ```

2. Bake the sheets for all six bodies:

   ```sh
   scripts/bake.sh web/snapshot.json --body all
   ```

   Other options: `--body white,gold` for some bodies, `--colors 31` for more colors. If the variable `KOI_PNG_DIR` names a folder of baked PNG and JSON files, `scripts/bake.sh` copies them from that folder and does not run Cargo. Use this when a different host does the bake.

3. Serve the `web/` folder with a static file server and open `index.html`.

### Daily update on GitHub

The workflow `.github/workflows/nightly.yml` makes a new koi each day at 00:20 UTC. It does these steps:

1. It runs `cargo test` and the node tests. If a test fails, the workflow stops before the bake.
2. It collects the public snapshot of the account with the token of the workflow. You do not have to add a secret.
3. It bakes all six bodies with `scripts/bake.sh` and makes sure that each body has its sheet and its manifest.
4. If the koi changed, it commits the files in `web/` to `main`. If the koi did not change, it makes no commit.
5. It renders the profile animation of the day (see the next section).
6. It pushes the animation to the branch `koi` of the profile repository `tonywonguf/tonywonguf`. This step needs the secret `PROFILE_DEPLOY_KEY`. If the secret is not set, the step does nothing.

To start the workflow at a different time, run `gh workflow run nightly.yml`. On a pull request, the workflow runs the same steps but does not commit.

### Profile animation

A GitHub README cannot run a script, so the profile shows an animated WebP image. The script `scripts/profile-koi.mjs` makes this image. The koi swims on a path that comes back to its start after one period (`web/koi-loop.js`). Thus the image loops with no jump. The water does not loop, so the last second of the image fades into the first second.

The date selects the look. The effect changes each day, and the body changes each day in a different order. To make the image of a day, do these steps:

1. Make sure that `ffmpeg`, Chromium and the `playwright-core` package are on the computer.
2. Run `node scripts/profile-koi.mjs koi.webp --date 2026-11-28`. Set `PLAYWRIGHT` to the folder of `playwright-core` and `CHROMIUM` to the browser binary if the script cannot find them.
3. Open `koi.webp`. The file `koi.webp.json` gives the effect, the body, the period, the frame count and the size in bytes.

The default image is 720 x 315 px at 12 frames each second. It is between 1 MB and 4 MB. The options `--width`, `--height`, `--fps` and `--quality` change it. If the output name ends in `.gif`, the script makes a GIF. A GIF is approximately 8 times larger than the WebP.

To show the image on the profile, do these steps one time:

1. Run `scripts/profile-key.sh`. It makes a deploy key with write access for the profile repository, and it adds the private key to this repository as the secret `PROFILE_DEPLOY_KEY`. The script gives the undo commands.
2. Add this line to the README of the profile repository:
   `<img src="https://raw.githubusercontent.com/tonywonguf/tonywonguf/koi/koi.webp" alt="A koi swims in a pond" width="720">`

The workflow replaces the one commit on the branch `koi` each night. Thus the history of the profile repository does not grow.

### Use the renderer on a page

The page must serve `koi-grain.js` and the `koi/` folder that the bake made.

```html
<canvas id="pond" style="width: 100%; aspect-ratio: 16 / 7"></canvas>
<script type="module">
  import { mountKoi } from "./koi-grain.js";
  const koi = await mountKoi(document.getElementById("pond"), { base: "koi" });
  // Later: koi.set({ effect: "ascii", cell: 5 }); koi.destroy();
</script>
```

With no options, each load shows a random body and a new effect, with cell size 3 and grain 0.02. The effect is never the same as the effect of the last load in the same browser. Set `body` or `effect` to a fixed value to stop this. The page `index.html` also reads `?effect=` and `?body=` from the URL.

The renderer does these things by itself:

- If the user asks for reduced motion, it draws the still koi one time, with no animation.
- A click or a tap drops food. The food floats for 8 seconds and blinks in its last 2.5 seconds. At most 3 pieces float at one time. A new piece removes the oldest piece. The koi swims to the nearest piece and eats it.
- It draws only while the canvas is on the screen and the tab is visible. It draws on each screen refresh, or on each second refresh above 90 Hz.
- If the browser has no WebGL2, it draws the still koi on a 2D canvas.

### Use the koi pond on a page

The pond module draws the koi in a small stone pond, in the five season tokens and the 8x8 Bayer dither of the page. Build it with `ESBUILD=/path/to/esbuild node scripts/build-pond.mjs`, copy `dist/pond/` and `web/koi/` to the site, and call `lazyPond(element, { base, palette, mode })` from `pond-loader.js`. [docs/pond.md](docs/pond.md) gives the options. The demo page is `web/pond.html`.

### Tests

- `cargo test` makes sure that the packing, the palette and the bake are correct and deterministic. It also makes sure that the pose grid has the head at the center, the bend in the correct direction, and a stroke and a tail phase that change the pose.
- `node --test tests/*.test.mjs` measures the motion model: the koi stays in view, the motion is smooth, the arcs are long, the path does not repeat, the U-turns start and end correctly, and the food rules are correct. It also tests the pose mix, the food blink and the random look. [docs/motion.md](docs/motion.md) gives the limits. The tests in `tests/loop.test.mjs` make sure that the loop path ends at its start pose, stays in the view, moves smoothly, never stops, and makes a whole number of tail beats. They also test the look of each day.
- `node tests/profile.mjs` runs the profile script with a small size. It makes sure that the WebP and the GIF exist, that the report and the frame count are correct, and that the change from the last frame to the first frame is like the other frame changes.
- `node --test tests/pond.test.mjs` tests the pond shape, the palette, the clock, the tail blend and the koi in the stone pond. `node tests/pond-e2e.mjs` tests the pond in headless Chromium. `node tests/motion-bench.mjs` and `node tests/pond-perf.mjs` give the motion and frame time measurements of [docs/pond.md](docs/pond.md).
- `node tests/browser.mjs [SCREENSHOT_DIR]` opens the page in headless Chromium. It requires a non-empty frame for each effect, for reduced motion and for the fallback. It clicks the pond and requires a visible pellet, at most 3 pellets, and no pellets after their life. It reloads the page and requires a new effect on each load. It also measures the draw time and fails on a console error. Set `PLAYWRIGHT` to the folder of the `playwright-core` package if Node cannot find it.

## Credits

- [git-koi](https://github.com/yalongwastaken/git-koi) by Anthony Yalong, MIT License. koi-grain uses a modified copy of git-koi (commit `3d2661c`, in `vendor/git-koi`) for the koi logic: collection, colors, bodies, growth, streak marks, behaviors and the drawing of the body. The baked frames are drawn by git-koi. [NOTICE](NOTICE) lists the changes to the copy. The license text is in [LICENSES/git-koi-MIT.txt](LICENSES/git-koi-MIT.txt), and the bake copies it next to the frames.
- [grainrad.com](https://grainrad.com) by Alim is the visual inspiration. grainrad.com has no license, so koi-grain contains no code, shader or asset from it. The effects use public methods (ordered dither, interleaved gradient noise, halftone, ASCII ramps, film grain), written for this project.

## License

MIT, Copyright (c) 2026 Tony Wong. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
