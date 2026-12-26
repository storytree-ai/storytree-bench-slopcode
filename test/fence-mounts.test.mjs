// The mount layout: only the workspace and storytree's own parts reach the agent's container,
// never a problem folder, the benchmark's clone, its catalog or a run's output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mountViolations } from "../fence/mounts.mjs";

const places = {
  problems: "/home/u/storytree-bench-slopcode/scb-problems",
  benchmark: "/home/u/storytree-bench-slopcode/slop-code-bench",
  catalog: "/home/u/.cache/scbench",
  outputs: "/home/u/storytree-bench-slopcode/runs/smoke",
};
const forbidden = Object.values(places);

const fencedLayout = {
  "/tmp/tmpab12cd": { bind: "/workspace", mode: "rw" },
  "/tmp/tmpef34gh/claude_home": { bind: "/home/agent/.claude", mode: "rw" },
  "/home/u/code/storytree": { bind: "/opt/storytree", mode: "ro" },
};

test("the fenced layout has no violation", () => {
  assert.deepEqual(mountViolations(fencedLayout, forbidden), []);
});

const leaks = [
  ["a problem folder", { [`${places.problems}/file_backup`]: { bind: "/problem", mode: "ro" } }],
  ["a problem's tests", { [`${places.problems}/file_backup/tests`]: "/tests" }],
  ["the benchmark's clone", { [places.benchmark]: { bind: "/opt/scb", mode: "ro" } }],
  ["the catalog", { [`${places.catalog}/problems`]: { bind: "/data", mode: "ro" } }],
  ["a run's output", { [`${places.outputs}/file_backup/checkpoint_1`]: { bind: "/out", mode: "ro" } }],
  ["a folder holding a forbidden place", { "/home/u": { bind: "/home/u", mode: "ro" } }],
  ["solutions by name", { "/srv/elsewhere/file_backup/solutions": { bind: "/s", mode: "ro" } }],
  ["the evaluation's test folder by name", { "/tmp/tmp99/.evaluation_tests": { bind: "/e", mode: "ro" } }],
  ["a forbidden name as the container target", { "/tmp/tmp77": { bind: "/scb-problems", mode: "ro" } }],
];

for (const [what, mounts] of leaks) {
  test(`refuses ${what}`, () => {
    const violations = mountViolations({ ...fencedLayout, ...mounts }, forbidden);
    assert.equal(violations.length, 1, JSON.stringify(violations));
    assert.equal(violations[0].host, Object.keys(mounts)[0]);
  });
}

test("as a command it exits 1 on a leaking layout and 0 on the fenced one", () => {
  const cli = fileURLToPath(new URL("../fence/mounts.mjs", import.meta.url));
  const run = (mounts) =>
    spawnSync(process.execPath, [cli], { input: JSON.stringify({ mounts, forbidden }), encoding: "utf8" });
  assert.equal(run(fencedLayout).status, 0);
  const leaking = run({ ...fencedLayout, [places.problems]: "/p" });
  assert.equal(leaking.status, 1);
  assert.match(leaking.stderr, /answer-key fence/);
});
