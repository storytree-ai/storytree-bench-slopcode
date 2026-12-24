// The adapter's container side: the relay to the library, the kept pytest run, the pnpm shim, and the
// branch each checkpoint starts on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resultsOf } from "../adapter/pytest-run.mjs";
import { relay } from "../adapter/relay.mjs";
import { startCheckpoint } from "../adapter/start.mjs";

Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });
const scratch = () => mkdtempSync(join(tmpdir(), "adapter-"));
const listen = (server, at) => new Promise((done) => server.listen(at, () => done(server)));

test("bytes cross from a TCP port through the socket to the library and back", async () => {
  const path = join(scratch(), "library.sock");
  const library = await listen(createServer((socket) => socket.on("data", (data) => socket.end(`answered ${data}`))), { host: "127.0.0.1", port: 0 });
  const host = await relay({ path }, { host: "127.0.0.1", port: library.address().port });
  const container = await relay({ host: "127.0.0.1", port: 0 }, { path });
  const said = await new Promise((done, fail) => {
    let text = "";
    const socket = createConnection({ host: "127.0.0.1", port: container.address().port });
    socket.on("data", (data) => (text += data)).on("end", () => done(text)).on("error", fail);
    socket.write("hello");
  });
  for (const server of [library, host, container]) server.close();
  assert.equal(said, "answered hello");
});

test("a pytest report is read as passes, failures, skips and files that would not load", () => {
  const { tests, unloaded } = resultsOf(`<testsuites><testsuite>
    <testcase classname="tests.test_a" name="test_1_1_ok" file="tests/test_a.py" line="3" time="0.1" />
    <testcase classname="tests.test_a" name="test_1_2[a&amp;b&gt;c]" file="tests/test_a.py" line="9" time="0.1"><failure message="assert 1 == 2">x</failure></testcase>
    <testcase classname="tests.test_a" name="test_1_3" file="tests/test_a.py" line="12" time="0.1"><error message="failed on setup">x</error></testcase>
    <testcase classname="tests.test_a" name="test_1_4" file="tests/test_a.py" line="15" time="0.1"><skipped type="pytest.skip" message="later">x</skipped></testcase>
    <testcase classname="" name="tests.test_b" time="0.0"><error message="collection failure">ImportError</error></testcase>
  </testsuite></testsuites>`);
  assert.deepEqual(tests.map(({ file, test: name, result }) => [file, name, result]), [
    ["tests/test_a.py", "test_1_1_ok", "pass"],
    ["tests/test_a.py", "test_1_2[a&b>c]", "fail"],
    ["tests/test_a.py", "test_1_3", "fail"],
    ["tests/test_a.py", "test_1_4", "skip"],
  ]);
  assert.deepEqual(unloaded, ["tests/test_b.py"]);
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("the first checkpoint gets a branch cut from a main that holds the static inputs, caches left out", () => {
  const workspace = scratch();
  writeFileSync(join(workspace, "input.txt"), "given");
  mkdirSync(join(workspace, ".venv"));
  writeFileSync(join(workspace, ".venv", "x"), "");
  startCheckpoint(workspace, 1);
  assert.equal(git(workspace, "branch", "--show-current"), "checkpoint-1");
  assert.equal(git(workspace, "ls-tree", "-r", "--name-only", "main"), "input.txt");
  assert.equal(git(workspace, "status", "--porcelain"), "");
});

test("a checkpoint starts from what the last one left, committed and merged or not", () => {
  const workspace = scratch();
  startCheckpoint(workspace, 1);
  writeFileSync(join(workspace, "committed.py"), "a = 1\n");
  git(workspace, "add", ".");
  git(workspace, "commit", "--quiet", "-m", "a");
  writeFileSync(join(workspace, "loose.py"), "b = 1\n");
  startCheckpoint(workspace, 2);
  assert.equal(git(workspace, "branch", "--show-current"), "checkpoint-2");
  assert.equal(git(workspace, "ls-tree", "-r", "--name-only", "main"), "committed.py\nloose.py");
  assert.equal(git(workspace, "rev-parse", "main"), git(workspace, "rev-parse", "HEAD"));
  const exclude = readFileSync(join(workspace, ".git/info/exclude"), "utf8");
  assert.equal(exclude.split("\n").filter((line) => line === ".venv/").length, 1);
});

test("pnpm hands storytree's words on, and says a step this workspace lacks did not run", () => {
  const bin = fileURLToPath(new URL("../adapter/bin", import.meta.url));
  const fake = scratch();
  writeFileSync(join(fake, "storytree"), '#!/bin/sh\necho "storytree: $*"\n');
  chmodSync(join(fake, "storytree"), 0o755);
  const pnpm = (...args) => spawnSync(join(bin, "pnpm"), args, { encoding: "utf8", env: { ...process.env, PATH: `${fake}:${process.env.PATH}` } });
  assert.equal(pnpm("-s", "storytree", "quality", "brief", "x", "--slice", "code").stdout, "storytree: quality brief x --slice code\n");
  const lint = pnpm("lint");
  assert.equal(lint.status, 1);
  assert.match(lint.stderr, /pnpm lint: NOT RUN/);
});

const pinned = fileURLToPath(new URL("../pinned", import.meta.url));
const unfetched = existsSync(join(pinned, "storytree/packages/app-setup/dist/storytree.mjs")) ? false : "pinned/ is not fetched here (pnpm fetch-storytree): the factory is private";

test("a run's library takes a storytree project over its socket, and stops when its stdin closes", { skip: unfetched }, async () => {
  const { spawn } = await import("node:child_process");
  const folder = scratch();
  const library = spawn(process.execPath, ["--import", join(pinned, "storytree/node_modules/tsx/dist/loader.mjs"), fileURLToPath(new URL("../host/library.mjs", import.meta.url)), pinned, folder], { stdio: ["pipe", "pipe", "inherit"] });
  const { port } = JSON.parse(await new Promise((done) => library.stdout.once("data", (data) => done(String(data)))));
  const exited = new Promise((done) => library.once("exit", done));
  try {
    const settings = JSON.parse(readFileSync(join(folder, "home/settings.json"), "utf8"));
    assert.equal(new URL(settings.library.address).port, String(port));
    assert.equal(new URL(settings.library.address).password, "");
    assert.ok(existsSync(join(folder, "socket/library.sock")));
    const workspace = scratch();
    git(workspace, "init", "--quiet");
    const set = spawnSync(process.execPath, [join(pinned, "storytree/packages/app-setup/dist/storytree.mjs"), "doctor", "--set-up", "file-backup"], {
      cwd: workspace, encoding: "utf8", env: { PATH: process.env.PATH, HOME: scratch(), STORYTREE_HOME: join(folder, "home") },
    });
    assert.equal(set.status, 0, set.stderr);
    assert.equal(JSON.parse(readFileSync(join(workspace, ".storytree/project.json"), "utf8")).project, "file-backup");
  } finally {
    library.stdin.end();
  }
  assert.equal(await exited, 0);
  assert.ok(existsSync(join(folder, "pgdata/PG_VERSION")), "the plan is kept after the run");
  assert.ok(!existsSync(join(folder, "pgdata/postmaster.pid")));
});
