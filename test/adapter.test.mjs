// The adapter's container side: the relay to the library, the kept pytest run, the pnpm shim, and the
// branch each checkpoint starts on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

const ask = (at) =>
  new Promise((done) => {
    let text = "";
    const socket = createConnection(at);
    socket.on("data", (data) => (text += data)).on("error", () => {}).on("close", () => done(text));
    socket.write("hello");
  });

test("the relay outlives a library that is away and a client that breaks off", { timeout: 10_000 }, async (t) => {
  const path = join(scratch(), "library.sock");
  const container = await relay({ host: "127.0.0.1", port: 0 }, { path });
  t.after(() => container.close());
  const at = { host: "127.0.0.1", port: container.address().port };
  assert.equal(await ask(at), "", "the client is let go when the library does not answer");
  let broke;
  const broken = new Promise((done) => (broke = done));
  const library = await listen(createServer((socket) => socket.on("error", () => {}).on("close", broke).on("data", (data) => String(data) === "hello" && socket.end("answered"))), { path });
  t.after(() => library.close());
  const client = createConnection(at, () => client.write("half", () => client.resetAndDestroy()));
  await broken;
  assert.equal(await ask(at), "answered");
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

const adapter = (path) => fileURLToPath(new URL(`../adapter/${path}`, import.meta.url));
function script(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

test("a pytest run keeps its results and its reds, and exits as pytest did", () => {
  const workspace = scratch();
  git(workspace, "init", "--quiet");
  const loop = scratch();
  const kept = join(loop, "kept");
  writeFileSync(join(loop, "keep.mjs"), `import { appendFileSync } from "node:fs";\nexport const keep = (...row) => appendFileSync(${JSON.stringify(kept)}, JSON.stringify(row) + "\\n");\n`);
  writeFileSync(join(loop, "test-runs.mjs"), 'import { keep } from "./keep.mjs";\nexport const recordTestRun = (root, tests) => keep("run", root, tests.map((test) => test.name));\nexport const recordEmptyRun = (root) => keep("empty", root);\n');
  writeFileSync(join(loop, "red-runs.mjs"), 'import { keep } from "./keep.mjs";\nexport const recordReds = (root, { tests, unloaded }) => keep("reds", root, tests.filter((test) => test.result === "fail").map((test) => test.name), unloaded);\n');
  const bin = scratch();
  const pytest = (report, status, python = join(workspace, ".venv/bin/python")) => {
    const written = report === undefined ? "" : `for word in "$@"; do case "$word" in --junitxml=*) cat > "\${word#--junitxml=}" <<'X'\n${report}\nX\n;; esac; done\n`;
    script(python, `#!/bin/sh\n${written}echo "ran: $*"\nexit ${status}\n`);
    writeFileSync(kept, "");
    const ran = spawnSync(process.execPath, [adapter("pytest-run.mjs"), "tests/test_a.py"], { cwd: workspace, encoding: "utf8", env: { ...process.env, STORYTREE_BASE_DEV_LOOP: loop, PATH: `${bin}:${process.env.PATH}` } });
    return { ran, rows: readFileSync(kept, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
  };
  const root = git(workspace, "rev-parse", "--show-toplevel");

  // Before there is a virtual environment, the machine's python3.
  const bare = pytest('<testcase classname="t" name="test_a" file="t.py" />', 0, join(bin, "python3"));
  assert.equal(bare.ran.status, 0);
  assert.deepEqual(bare.rows, [["run", root, ["test_a"]], ["reds", root, [], []]]);

  const red = pytest('<testcase classname="t" name="test_a" file="t.py" /><testcase classname="t" name="test_b" file="t.py"><failure message="x">x</failure></testcase>', 1);
  assert.equal(red.ran.status, 1);
  assert.match(red.ran.stdout, /ran: -m pytest .*tests\/test_a\.py/);
  assert.deepEqual(red.rows, [["run", root, ["test_a", "test_b"]], ["reds", root, ["test_b"], []]]);

  const unloaded = pytest('<testcase classname="" name="t"><error message="collection failure">x</error></testcase>', 2);
  assert.equal(unloaded.ran.status, 2);
  assert.deepEqual(unloaded.rows, [["reds", root, [], ["t.py"]]]);

  assert.deepEqual(pytest("<testsuites />", 5).rows, [["empty", root], ["reds", root, [], []]]);

  const crashed = pytest(undefined, 3);
  assert.equal(crashed.ran.status, 3);
  assert.deepEqual(crashed.rows, []);
});

const freePort = async () => {
  const server = await listen(createServer(), { host: "127.0.0.1", port: 0 });
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
};

test("a checkpoint's start reaches the library, sets the project up once and leaves its branch", async () => {
  const path = join(scratch(), "library.sock");
  const library = await listen(createServer((socket) => socket.on("error", () => {}).on("data", () => socket.end("the library"))), { path });
  const bin = scratch();
  const log = join(bin, "log");
  script(join(bin, "storytree"), `#!/bin/sh\necho "$*" >> ${log}\nif [ "$1" = doctor ]; then mkdir -p .storytree; echo '{}' > .storytree/project.json; fi\n`);
  const workspace = scratch();
  const port = await freePort();
  const start = async (checkpoint) => {
    writeFileSync(log, "");
    const child = spawn(process.execPath, [adapter("start.mjs"), String(checkpoint), "file-backup", String(port), path], { cwd: workspace, stdio: "inherit", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(await new Promise((done) => child.on("exit", done)), 0);
    return readFileSync(log, "utf8").trim().split("\n");
  };
  try {
    const settings = ["settings set module micks-dev-loop plugin micks-dev-loop", "settings set idle-after 1m"];
    assert.deepEqual(await start(1), ["doctor --set-up file-backup", ...settings]);
    assert.equal(await ask({ host: "127.0.0.1", port }), "the library");
    assert.equal(git(workspace, "ls-tree", "-r", "--name-only", "main"), ".storytree/project.json");
    assert.deepEqual(await start(2), settings);
    assert.equal(git(workspace, "branch", "--show-current"), "checkpoint-2");
  } finally {
    spawnSync("pkill", ["-f", `relay.mjs ${port} ${path}`]);
    library.close();
  }
});

test("a checkpoint does not start when the relay to its library does not come up", async () => {
  const workspace = scratch();
  // Alone in its folder: there is no relay for it to start.
  const alone = join(scratch(), "start.mjs");
  copyFileSync(adapter("start.mjs"), alone);
  const port = await freePort();
  const ran = spawnSync(process.execPath, [alone, "1", "file-backup", String(port), join(workspace, "library.sock")], { cwd: workspace, encoding: "utf8" });
  assert.notEqual(ran.status, 0);
  assert.match(ran.stderr, new RegExp(`library does not answer on 127\\.0\\.0\\.1:${port}`));
  assert.equal(existsSync(join(workspace, ".git")), false);
});

test("pnpm hands storytree's words on, runs the workspace's tests, and says a step it lacks did not run", () => {
  const fake = scratch();
  script(join(fake, "storytree"), '#!/bin/sh\necho "storytree: $*"\n');
  script(join(fake, "node"), '#!/bin/sh\necho "$(pwd): $*"\n');
  const here = realpathSync(scratch());
  const pnpm = (...args) => spawnSync(adapter("bin/pnpm"), args, { cwd: fake, encoding: "utf8", env: { ...process.env, PATH: `${fake}:${process.env.PATH}` } });
  assert.equal(pnpm("-s", "storytree", "quality", "brief", "x", "--slice", "code").stdout, "storytree: quality brief x --slice code\n");
  assert.equal(pnpm("-C", here, "test", "tests/test_a.py").stdout, `${here}: /opt/adapter/pytest-run.mjs tests/test_a.py\n`);
  assert.equal(pnpm("-C", here, "run", "gate").stdout, `${here}: /opt/adapter/pytest-run.mjs\n`);
  const lint = pnpm("lint");
  assert.equal(lint.status, 1);
  assert.match(lint.stderr, /pnpm lint: NOT RUN/);
});

const libraryScript = fileURLToPath(new URL("../host/library.mjs", import.meta.url));

test("a library folder whose socket path is too long is refused before Postgres starts", () => {
  const pinned = scratch();
  script(join(pinned, "storytree/packages/local-postgres/src/index.ts"), 'export const start = () => { console.log("started"); };\n');
  script(join(pinned, "storytree/packages/keys/src/index.ts"), "export const saveKey = () => {};\n");
  const ran = spawnSync(process.execPath, [libraryScript, pinned, join(scratch(), "x".repeat(100))], { encoding: "utf8" });
  assert.notEqual(ran.status, 0);
  assert.equal(ran.stdout, "");
  assert.match(ran.stderr, /too long for a Unix socket/);
});

const pinned = fileURLToPath(new URL("../pinned", import.meta.url));
const command = join(pinned, "storytree/packages/app-setup/dist/storytree.mjs");
const unfetched = existsSync(command) ? false : "other: pinned/ is not fetched here (pnpm fetch-storytree): the factory is private";

test("a plan written over the library's socket is read back after the library stops and starts again", { skip: unfetched }, async () => {
  const folder = scratch();
  const workspace = scratch();
  git(workspace, "init", "--quiet");
  const settingsFile = join(folder, "home/settings.json");
  // Runs storytree against the library through its socket alone, as the container does.
  const withLibrary = async (use) => {
    const library = spawn(process.execPath, ["--import", join(pinned, "storytree/node_modules/tsx/dist/loader.mjs"), libraryScript, pinned, folder], { stdio: ["pipe", "pipe", "inherit"] });
    const exited = new Promise((done) => library.once("exit", done));
    const { port } = JSON.parse(await new Promise((done) => library.stdout.once("data", (data) => done(String(data)))));
    const container = await relay({ host: "127.0.0.1", port: 0 }, { path: join(folder, "socket/library.sock") });
    try {
      const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
      const address = new URL(settings.library.address);
      assert.equal(address.port, String(port));
      assert.equal(address.password, "");
      address.port = String(container.address().port);
      writeFileSync(settingsFile, JSON.stringify({ ...settings, library: { ...settings.library, address: address.href } }));
      await use((...args) => promisify(execFile)(process.execPath, [command, ...args], { cwd: workspace, env: { PATH: process.env.PATH, HOME: folder, STORYTREE_HOME: join(folder, "home") } }));
    } finally {
      container.close();
      library.stdin.end();
    }
    assert.equal(await exited, 0);
  };
  await withLibrary(async (storytree) => {
    await storytree("doctor", "--set-up", "file-backup");
    await storytree("arc", "new", "--title", "Kept across checkpoints", "--intent", "x", "--end-state", "y", "--project", "file-backup");
  });
  await withLibrary(async (storytree) => assert.match((await storytree("arc", "list")).stdout, /Kept across checkpoints/));
});
