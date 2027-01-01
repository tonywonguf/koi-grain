// Tests for the rights of the jobs in .github/workflows/nightly.yml.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/nightly.yml", import.meta.url),
  "utf8",
).replace(/^\s*#.*\n/gm, "");
const [head, body] = workflow.split(/^jobs:\n/m);
// The text of each job, by its name.
const jobs = Object.fromEntries(
  body
    .split(/^(?=  [\w-]+:\n)/m)
    .map((text) => [text.match(/^ {2}([\w-]+):/)[1], text]),
);
const canWrite = (text) => /: write\b|write-all/.test(text);
const hasSecret = (text) => /\bsecrets\b/.test(text);
const runsPackages = (text) =>
  /\b(npm|npx|pip|cargo|rustup|apt-get|node|scripts\/\S+) /.test(text);

test("the workflow gives no write access to all jobs", () => {
  assert.match(head, /^permissions:\n  contents: read\n/m);
  assert.ok(!canWrite(head));
});

test("a job with a secret or with write access runs no package and no script", () => {
  const strong = Object.keys(jobs).filter(
    (name) => canWrite(jobs[name]) || hasSecret(jobs[name]),
  );
  assert.deepEqual(strong, ["publish"]);
  assert.ok(!runsPackages(jobs.publish), "publish only copies and pushes");
  assert.ok(!/actions\/cache/.test(jobs.publish), "publish restores no cache");
  assert.match(jobs.publish, /^    if: .*github\.event_name != 'pull_request' && needs\.bake\.result == 'success'/m);
});

test("the jobs that run packages keep no token in the checkout", () => {
  const building = Object.keys(jobs).filter((name) => runsPackages(jobs[name]));
  assert.deepEqual(building, ["bake", "animation"]);
  for (const name of building) {
    const checkouts = jobs[name].match(/actions\/checkout@/g).length;
    const without = jobs[name].match(/persist-credentials: false/g) ?? [];
    assert.equal(without.length, checkouts, name);
  }
});

test("each action has a fixed commit", () => {
  const actions = [...workflow.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
  assert.ok(actions.length > 0);
  for (const action of actions) assert.match(action, /@[0-9a-f]{40}$/);
});

test("the job that can write unpacks artifacts only inside their folder", () => {
  // download-artifact before v7 follows ".." in the middle of a file name.
  const majors = [...jobs.publish.matchAll(/download-artifact@\S+ # v(\d+)/g)].map((m) => +m[1]);
  assert.equal(majors.length, 2);
  for (const major of majors) assert.ok(major >= 7, `v${major}`);
});
