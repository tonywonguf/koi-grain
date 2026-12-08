// Motion measurements for the pond renderer: the old frame logic (one variable
// step per frame, the nearest tail phase) against the new one (fixed steps,
// interpolation, a blend of the two nearest tail phases). Both run the same koi
// in the same pond. Usage: node tests/motion-bench.mjs [--json]
import { createKoi, hashSeed, random } from "../web/koi-motion.js";
import { pondShape, rimBounds, waterDistance } from "../web/pond-shape.js";
import {
  blendPose,
  createClock,
  snapshot,
  tailPose,
} from "../web/pond-frame.js";

const TAU = Math.PI * 2;
const GRID = { phases: 24, strokes: [0.15, 0.43, 0.72, 1.0], bends: [0] };
const LENGTH = 139;
const KOI_LENGTH = 0.48;

/** The pond of the module, in swim space. */
export function pondKoi(pathSeed, behavior = "dart", options = {}) {
  const shape = pondShape(hashSeed("koi-pond", "tonywonguf"), {
    rim: options.rim,
  });
  const b = rimBounds(shape);
  const k = LENGTH / (options.koiLength ?? KOI_LENGTH);
  return createKoi({
    width: (b[2] - b[0]) * k,
    height: (b[3] - b[1]) * k,
    length: LENGTH,
    behavior,
    seed: hashSeed("2026-11-29", 1508),
    pathSeed,
    boundary: {
      distance: (x, y) => waterDistance(shape, x / k + b[0], y / k + b[1]) * k,
      center: [-b[0] * k, -b[1] * k],
    },
  });
}

/** Frame gaps in seconds for `seconds` of time. */
export function schedule(name, seconds, seed = 5) {
  const r = random(seed);
  const gaps = [];
  let total = 0;
  while (total < seconds) {
    let gap;
    if (name === "60") gap = 1 / 60;
    else if (name === "30") gap = 1 / 30;
    else if (name === "72") gap = 1 / 72;
    else if (name === "60-jank")
      gap = (r.next() < 0.08 ? 2 : 1) / 60 + (r.next() - 0.5) * 0.001;
    else if (name === "30-phone")
      gap = (r.next() < 0.05 ? 1.5 : 1) / 30 + (r.next() - 0.5) * 0.006;
    else throw new Error(name);
    gaps.push(gap);
    total += gap;
  }
  return gaps;
}

// The displayed tail phase in phase steps (continuous for the blend).
function shownPhase(pose, blend) {
  const tail = tailPose(GRID, pose.phase, pose.stroke);
  const index = tail.frames[0] % GRID.phases;
  return blend ? index + tail.phaseMix : index;
}

/** Run one pipeline. Returns one record per drawn frame. */
export function run(pipeline, gaps, pathSeed = 11) {
  const koi = pondKoi(pathSeed);
  const clock = createClock(1 / 60);
  let before = snapshot(koi.state);
  let time = 0;
  let simTime = 0;
  const frames = [];
  for (const gap of gaps) {
    time += gap;
    let pose;
    let shownTime;
    if (pipeline === "old") {
      koi.step(gap);
      simTime += Math.min(gap, 0.25);
      pose = snapshot(koi.state);
      shownTime = simTime;
    } else {
      const steps = clock.advance(gap);
      for (let i = 0; i < steps; i++) {
        before = snapshot(koi.state);
        koi.step(clock.step);
        simTime += clock.step;
      }
      pose = blendPose(before, snapshot(koi.state), clock.alpha);
      // The draw shows the time one step behind the clock.
      shownTime = simTime - clock.step + clock.alpha * clock.step;
    }
    frames.push({
      time,
      shownTime,
      pose,
      phase: shownPhase(pose, pipeline === "new"),
    });
  }
  return frames;
}

// A fine reference path: steps of 1/600 s would change the random draws, so the
// reference is the same pipeline at 60 Hz with no jitter, sampled per step.
function phaseError(frames) {
  // The error between the shown phase and the true phase of the shown pose.
  let sum = 0;
  let max = 0;
  for (const f of frames) {
    const truth = ((((f.pose.phase / TAU) % 1) + 1) % 1) * GRID.phases;
    let e = Math.abs(truth - f.phase);
    e = Math.min(e, GRID.phases - e);
    sum += e * e;
    max = Math.max(max, e);
  }
  return { rms: Math.sqrt(sum / frames.length), max };
}

function holds(frames) {
  // Frames that show the same tail pose as the frame before, while time moved.
  let count = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1];
    const b = frames[i];
    const tailA = tailPose(GRID, a.pose.phase, a.pose.stroke);
    const tailB = tailPose(GRID, b.pose.phase, b.pose.stroke);
    const sameFrames = tailA.frames.join() === tailB.frames.join();
    const sameMix =
      Math.abs(tailA.strokeMix - tailB.strokeMix) < 0.02 &&
      (b.phase === a.phase || Math.abs(b.phase - a.phase) < 0.02);
    if (sameFrames && sameMix) count++;
  }
  return count / (frames.length - 1);
}

// The largest step of the shown tail pose in one frame, divided by the mean
// step: a pose that holds and then jumps gives a high ratio.
function popRatio(frames) {
  const steps = [];
  for (let i = 1; i < frames.length; i++) {
    let d = Math.abs(frames[i].phase - frames[i - 1].phase);
    d = Math.min(d, GRID.phases - d);
    steps.push(d);
  }
  const mean = steps.reduce((sum, v) => sum + v, 0) / steps.length || 1e-9;
  const sorted = [...steps].sort((x, y) => x - y);
  return { mean, p99: sorted[Math.floor(sorted.length * 0.99)] / mean };
}

/** The largest gap between two runs at the same shown times, in body lengths. */
export function divergence(pipeline, rateA, rateB, seconds = 20) {
  const a = run(pipeline, schedule(rateA, seconds));
  const b = run(pipeline, schedule(rateB, seconds));
  // Compare at the shown times of run b, with run a interpolated linearly.
  let worst = 0;
  let j = 0;
  for (const fb of b) {
    while (j < a.length - 1 && a[j + 1].shownTime <= fb.shownTime) j++;
    if (j >= a.length - 1 || a[j].shownTime > fb.shownTime) continue;
    const fa0 = a[j];
    const fa1 = a[j + 1];
    const t =
      (fb.shownTime - fa0.shownTime) / (fa1.shownTime - fa0.shownTime || 1);
    const x = fa0.pose.x + (fa1.pose.x - fa0.pose.x) * t;
    const y = fa0.pose.y + (fa1.pose.y - fa0.pose.y) * t;
    worst = Math.max(worst, Math.hypot(x - fb.pose.x, y - fb.pose.y));
  }
  return worst / LENGTH;
}

// Screen jitter: the shown position against the true position at the shown
// time, from a 1/600 s reference that has the same random draws (the same
// 1/60 s steps, interpolated). Only the new pipeline has the same draws at
// every rate, so this compares each run with its own 60 Hz path.
function speedJitter(frames) {
  // The ratio of the shown speed to the median shown speed, frame by frame.
  const speeds = [];
  for (let i = 1; i < frames.length; i++) {
    const dt = frames[i].time - frames[i - 1].time;
    const d = Math.hypot(
      frames[i].pose.x - frames[i - 1].pose.x,
      frames[i].pose.y - frames[i - 1].pose.y,
    );
    speeds.push(d / dt);
  }
  let sum = 0;
  for (let i = 1; i < speeds.length; i++)
    sum += Math.abs(speeds[i] - speeds[i - 1]);
  const mean = speeds.reduce((s, v) => s + v, 0) / speeds.length;
  return sum / (speeds.length - 1) / mean;
}

export function measure() {
  const out = {};
  for (const name of ["60", "60-jank", "30-phone", "72"]) {
    const gaps = schedule(name, 60);
    for (const pipeline of ["old", "new"]) {
      const frames = run(pipeline, gaps);
      const error = phaseError(frames);
      const pop = popRatio(frames);
      out[`${name}/${pipeline}`] = {
        tailHolds: +holds(frames).toFixed(3),
        tailErrorRms: +error.rms.toFixed(3),
        tailErrorMax: +error.max.toFixed(3),
        tailPopP99: +pop.p99.toFixed(2),
        speedJitter: +speedJitter(frames).toFixed(3),
      };
    }
  }
  for (const pipeline of ["old", "new"]) {
    out[`divergence/${pipeline}`] = {
      "30vs60": +divergence(pipeline, "60", "30").toFixed(3),
      "72vs60": +divergence(pipeline, "60", "72").toFixed(3),
      jankvs60: +divergence(pipeline, "60", "60-jank").toFixed(3),
    };
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = measure();
  if (process.argv.includes("--json"))
    console.log(JSON.stringify(result, null, 2));
  else console.table(result);
}
