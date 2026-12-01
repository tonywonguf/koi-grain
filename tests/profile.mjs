// End-to-end test for the profile animation (scripts/profile-koi.mjs).
//
// Usage: node tests/profile.mjs
// Needs: ffmpeg, the Playwright package (playwright-core) and a Chromium, as for
// scripts/profile-koi.mjs (set PLAYWRIGHT and CHROMIUM when they are not found).
//
// The test runs the script as a user does, with a small size. It makes sure that
// the WebP and the GIF exist, that the report is correct, that the look comes
// from the date, and that the loop has no jump from the last frame to the first.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EFFECTS } from "../web/koi-grain.js";
import { dailyLook } from "../web/koi-loop.js";

const script = fileURLToPath(
  new URL("../scripts/profile-koi.mjs", import.meta.url),
);
const root = fileURLToPath(new URL("../web/", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "profile-test-"));
let failures = 0;
const check = (ok, text) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${text}`);
  if (!ok) failures++;
};
const render = (out, ...more) =>
  spawnSync("node", [script, out, ...more], {
    encoding: "utf8",
    timeout: 600000,
  });

// 1. No output path: the script shows the usage and stops with code 2.
const bare = render("--date");
check(
  bare.status === 2 && /Usage/.test(bare.stderr),
  "no output path gives the usage, code 2",
);

// 2. A WebP for a known date.
const date = "2026-11-28";
const manifest = JSON.parse(readFileSync(join(root, "koi/koi.json"), "utf8"));
const look = dailyLook(date, EFFECTS, Object.keys(manifest.bodies).sort());
const webp = join(work, "koi.webp");
const a = render(
  webp,
  "--date",
  date,
  "--width",
  "240",
  "--height",
  "105",
  "--fps",
  "6",
);
check(a.status === 0, `the WebP render ends with code 0 ${a.stderr.trim()}`);
if (a.status === 0) {
  const report = JSON.parse(readFileSync(`${webp}.json`, "utf8"));
  check(
    report.effect === look.effect && report.body === look.body,
    `the look of ${date} is ${look.effect} ${look.body}`,
  );
  check(
    report.period >= 7 && report.period <= 18,
    `the period is ${report.period} s`,
  );
  check(
    Number.isInteger(report.beats) && report.beats >= 1,
    `${report.beats} tail beats`,
  );
  check(
    report.frames === Math.round(report.period * 6),
    `${report.frames} frames at 6 fps`,
  );
  check(
    report.size[0] === 240 && report.size[1] === 105,
    `size ${report.size}`,
  );
  const bytes = readFileSync(webp);
  check(
    bytes.subarray(0, 4).toString() === "RIFF" &&
      bytes.subarray(8, 12).toString() === "WEBP",
    "the file is a WebP",
  );
  // Each frame of an animated WebP is one ANMF chunk.
  let frames = 0;
  for (let i = bytes.indexOf("ANMF"); i >= 0; i = bytes.indexOf("ANMF", i + 4))
    frames++;
  check(frames === report.frames, `the WebP has ${frames} frames`);
  check(bytes.includes("ANIM"), "the WebP is animated");
  check(
    statSync(webp).size === report.bytes && report.bytes < 5e6,
    `${report.bytes} bytes, below 5 MB`,
  );
}

// 3. A GIF of another day: decode it and measure the seam of the loop.
const gif = join(work, "koi.gif");
const b = render(
  gif,
  "--date",
  "2026-11-29",
  "--width",
  "160",
  "--height",
  "70",
  "--fps",
  "8",
);
check(b.status === 0, `the GIF render ends with code 0 ${b.stderr.trim()}`);
if (b.status === 0) {
  const report = JSON.parse(readFileSync(`${gif}.json`, "utf8"));
  check(
    report.effect !== look.effect,
    `the next day has another effect (${report.effect})`,
  );
  const [w, h] = report.size;
  const raw = spawnSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-i",
      gif,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ],
    {
      maxBuffer: 1 << 30,
    },
  ).stdout;
  const size = w * h * 3;
  const count = raw.length / size;
  check(count === report.frames, `the GIF has ${count} frames`);
  // The change between two frames: the number of pixels that change by more
  // than 10 percent. The change from the last frame to the first frame must be
  // like the changes between the other neighbor frames.
  const change = (i, j) => {
    let n = 0;
    for (let p = 0; p < size; p += 3) {
      const d = Math.max(
        Math.abs(raw[i * size + p] - raw[j * size + p]),
        Math.abs(raw[i * size + p + 1] - raw[j * size + p + 1]),
        Math.abs(raw[i * size + p + 2] - raw[j * size + p + 2]),
      );
      if (d > 25) n++;
    }
    return n;
  };
  const steps = [];
  for (let i = 0; i + 1 < count; i++) steps.push(change(i, i + 1));
  const seam = change(count - 1, 0);
  const sorted = steps.toSorted((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)];
  const max = sorted.at(-1);
  check(median > 0, `the frames change (median ${median} px)`);
  check(
    seam <= max && seam <= 2 * median,
    `the seam changes ${seam} px (median ${median}, max ${max})`,
  );
  // A frame from the middle of the loop is not like the first frame.
  check(
    change(Math.floor(count / 2), 0) > seam,
    "the koi moves away during the loop",
  );
}

rmSync(work, { recursive: true, force: true });
console.log(failures ? `${failures} checks failed` : "all checks passed");
process.exit(failures ? 1 : 0);
