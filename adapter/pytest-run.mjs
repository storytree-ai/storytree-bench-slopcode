#!/usr/bin/env node
// The workspace's test run, kept as storytree's own `pnpm test` keeps one: a red goes to the red-run
// log, and a run over a committed tree is kept at its commit, which the review asks for.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
const plain = (text) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[name]);

// A JUnit report (xunit1, which names each test's file) as storytree's logs hold a run. A test file
// that failed to load is not a test: pytest reports it as an error with no file.
export function resultsOf(xml) {
  const tests = [];
  const unloaded = [];
  for (const [, open, , body = ""] of xml.matchAll(/<testcase((?:\s[\w:]+="[^"]*")*)\s*(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = plain(attribute(open, "name"));
    const file = plain(attribute(open, "file"));
    const inner = body ?? "";
    if (/<error[^>]*collection failure/.test(inner)) {
      unloaded.push(file || `${name.replaceAll(".", "/")}.py`);
      continue;
    }
    const result = /<(failure|error)\b/.test(inner) ? "fail" : /<skipped\b/.test(inner) ? "skip" : "pass";
    tests.push({ file, test: name, name, suites: [], result });
  }
  return { tests, unloaded };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const loop = process.env.STORYTREE_BASE_DEV_LOOP ?? "/opt/pinned/storytree/packages/base-dev-loop/src";
  const { recordEmptyRun, recordTestRun } = await import(join(loop, "test-runs.mjs"));
  const { recordReds } = await import(join(loop, "red-runs.mjs"));
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const python = [join(root, ".venv/bin/python"), "python3"].find((path) => path === "python3" || existsSync(path));
  const folder = mkdtempSync(join(tmpdir(), "pytest-run-"));
  const report = join(folder, "report.xml");
  const ran = spawnSync(python, ["-m", "pytest", `--junitxml=${report}`, "-o", "junit_family=xunit1", "--rootdir", root, ...process.argv.slice(2)], { stdio: "inherit" });
  if (existsSync(report)) {
    const { tests, unloaded } = resultsOf(readFileSync(report, "utf8"));
    if (tests.length > 0) recordTestRun(root, tests);
    else if (unloaded.length === 0) recordEmptyRun(root);
    recordReds(root, { tests, unloaded });
  }
  rmSync(folder, { recursive: true, force: true });
  process.exit(ran.status ?? 1);
}
