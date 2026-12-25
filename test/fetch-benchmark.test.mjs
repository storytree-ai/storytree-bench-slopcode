// The fetch script, run against local repositories: it checks each clone out at its pin, moves an
// existing clone to a new pin, and refuses a folder git would track.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chosen, fetchBenchmark } from "../scripts/fetch-benchmark.mjs";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "fetch-benchmark-"));
  const upstream = join(dir, "upstream");
  git(dir, "init", "--quiet", upstream);
  writeFileSync(join(upstream, "spec.md"), "first\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "--quiet", "-m", "first");
  const first = git(upstream, "rev-parse", "HEAD");
  writeFileSync(join(upstream, "spec.md"), "second\n");
  git(upstream, "commit", "--quiet", "-am", "second");
  const second = git(upstream, "rev-parse", "HEAD");
  const root = join(dir, "checkout");
  git(dir, "init", "--quiet", root);
  writeFileSync(join(root, ".gitignore"), "bench/\n");
  return { upstream, first, second, root };
}

test("clones a folder at its pin, then moves the existing clone to a new pin", () => {
  const { upstream, first, second, root } = fixture();
  fetchBenchmark(root, { bench: { repo: upstream, commit: first } });
  assert.equal(git(join(root, "bench"), "rev-parse", "HEAD"), first);
  assert.equal(readFileSync(join(root, "bench", "spec.md"), "utf8"), "first\n");

  fetchBenchmark(root, { bench: { repo: upstream, commit: second } });
  assert.equal(git(join(root, "bench"), "rev-parse", "HEAD"), second);
  assert.equal(readFileSync(join(root, "bench", "spec.md"), "utf8"), "second\n");
});

test("refuses a folder git would track, and fetches nothing into it", () => {
  const { upstream, first, root } = fixture();
  assert.throws(() => fetchBenchmark(root, { tracked: { repo: upstream, commit: first } }), /not git-ignored/);
  assert.equal(existsSync(join(root, "tracked")), false);
});

test("a folder named is fetched alone, none named fetches all, and one with no pin is refused", () => {
  const pins = { harness: { commit: "a" }, problems: { commit: "b" } };
  assert.deepEqual(chosen(pins, ["harness"]), { harness: { commit: "a" } });
  assert.deepEqual(chosen(pins, []), pins);
  assert.throws(() => chosen(pins, ["harnes"]), /no pin for harnes: the pinned folders are harness, problems/);
});
