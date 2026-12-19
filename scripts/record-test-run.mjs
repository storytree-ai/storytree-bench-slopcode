// A node:test reporter that keeps each run where storytree's code review reads it (storytree's
// packages/base-dev-loop/src/test-runs.mjs, readTestRun): <git common dir>/storytree/test-runs/<commit>.jsonl,
// one {file, name, suites, status} row per test, and only when the tree has no uncommitted change.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

const git = (dir, ...args) => {
  try {
    return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
};

export default async function* testRun(source) {
  const names = new Map();
  const tests = [];
  for await (const { type, data } of source) {
    if ((type !== "test:dequeue" && type !== "test:complete") || data.file === undefined) continue;
    const key = (id) => `${data.file}\0${id}`;
    if (type === "test:dequeue") {
      names.set(key(data.testId), { name: data.name, parentId: data.parentId });
      continue;
    }
    if (data.details.type === "suite" || (data.nesting === 0 && path.resolve(data.name) === path.resolve(data.file))) continue;
    const suites = [];
    for (let parent = names.get(key(data.testId))?.parentId; names.has(key(parent)); parent = names.get(key(parent)).parentId) suites.unshift(names.get(key(parent)).name);
    const failed = !data.details.passed && data.details.error?.failureType !== "subtestsFailed";
    tests.push({ file: data.file, name: data.name, suites, status: data.skip || data.todo ? "skipped" : failed ? "failed" : "passed" });
  }
  record(process.cwd(), tests);
}

function record(dir, tests) {
  const root = git(dir, "rev-parse", "--show-toplevel")?.trim();
  const commit = git(dir, "rev-parse", "HEAD")?.trim();
  const common = git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir")?.trim();
  if (!root || !commit || !common || tests.length === 0 || git(dir, "status", "--porcelain") !== "") return;
  const from = (file) => path.relative(realpathSync(root), realpathSync(path.resolve(dir, file))).replaceAll("\\", "/");
  const log = path.join(common, "storytree", "test-runs", `${commit}.jsonl`);
  mkdirSync(path.dirname(log), { recursive: true });
  appendFileSync(log, tests.map((test) => `${JSON.stringify({ ...test, file: from(test.file) })}\n`).join(""));
}
