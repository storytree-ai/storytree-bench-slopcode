import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const reporter = fileURLToPath(new URL("../scripts/record-test-run.mjs", import.meta.url));
const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function repoWithTests() {
  const dir = mkdtempSync(path.join(tmpdir(), "record-test-run-"));
  made.push(dir);
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(
    path.join(dir, "sample.test.mjs"),
    `import { describe, test } from "node:test";
test("passes", () => {});
test("is skipped", { skip: true }, () => {});
describe("outer", () => { describe("inner", () => { test("nested", () => {}); }); });
`,
  );
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "sample");
  return { dir, commit: git("rev-parse", "HEAD"), log: path.join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "storytree", "test-runs", `${git("rev-parse", "HEAD")}.jsonl`) };
}

function runTests(dir) {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  execFileSync(process.execPath, ["--test", `--test-reporter=${reporter}`, "--test-reporter-destination=stdout"], { cwd: dir, encoding: "utf8", env });
}

test("a run on a clean tree keeps every test, not its suites, in the commit's test-run log", () => {
  const { dir, log } = repoWithTests();
  runTests(dir);
  const rows = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(
    rows.sort((a, b) => a.name.localeCompare(b.name)),
    [
      { file: "sample.test.mjs", name: "is skipped", suites: [], status: "skipped" },
      { file: "sample.test.mjs", name: "nested", suites: ["outer", "inner"], status: "passed" },
      { file: "sample.test.mjs", name: "passes", suites: [], status: "passed" },
    ],
  );
});

test("a run on a tree with uncommitted changes keeps nothing", () => {
  const { dir, log } = repoWithTests();
  writeFileSync(path.join(dir, "loose.txt"), "uncommitted\n");
  runTests(dir);
  assert.equal(existsSync(log), false);
});

test("a failing test is kept as failed", () => {
  const { dir, log } = repoWithTests();
  writeFileSync(path.join(dir, "sample.test.mjs"), `import { test } from "node:test";\ntest("breaks", () => { throw new Error("no"); });\n`);
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "red"], { cwd: dir });
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  assert.throws(() => runTests(dir));
  const rows = readFileSync(path.join(path.dirname(log), `${commit}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows, [{ file: "sample.test.mjs", name: "breaks", suites: [], status: "failed" }]);
});
