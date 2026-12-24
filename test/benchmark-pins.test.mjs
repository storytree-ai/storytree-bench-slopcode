// The benchmark is pinned, fetched by script into git-ignored folders, and nothing of it is tracked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pins = JSON.parse(readFileSync(new URL("../scripts/benchmark-pins.json", import.meta.url), "utf8"));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

test("each clone is pinned at the full commit research read", () => {
  assert.equal(pins["slop-code-bench"].repo, "https://github.com/SprocketLab/slop-code-bench.git");
  assert.equal(pins["slop-code-bench"].commit, "de70a479acce7b565d2d0c772f48d7c881c15510");
  assert.equal(pins["scb-problems"].repo, "https://github.com/gabeorlanski/scb-problems.git");
  assert.equal(pins["scb-problems"].commit, "9cd9ca3a51c3d3e2a99d2488a25baf73a2204451");
});

test("each clone's folder is git-ignored", () => {
  for (const folder of Object.keys(pins)) {
    assert.equal(git("check-ignore", `${folder}/`, `${folder}/file_backup/tests/test_checkpoint_1.py`).trim().split("\n").length, 2);
  }
});

test("no tracked file is the benchmark's, a problem's tests or solutions, or a run's output", () => {
  const leaked = git("ls-files")
    .split("\n")
    .filter((path) =>
      /^(slop-code-bench|scb-problems|runs)\//.test(path) ||
      /(^|\/)(solutions?|\.evaluation_tests)\//.test(path) ||
      /(^|\/)test_checkpoint_\d+\.py$/.test(path) ||
      /(^|\/)(evaluation\.json|reports\.parquet|checkpoint_results\.jsonl)$/.test(path),
    );
  assert.deepEqual(leaked, []);
});
