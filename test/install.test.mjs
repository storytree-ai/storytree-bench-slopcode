// Putting storytree into a harness checkout, and the pins of the storytree it runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { atHome, linkStorytree, run } from "../scripts/fetch-storytree.mjs";
import { installAgent } from "../scripts/install-agent.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const REGISTRY = "from slop_code.agent_runner.registry import iter_agent_config_types\n";

function checkout(init = `import a\n${REGISTRY}\nunion = iter_agent_config_types()\n`) {
  const dir = mkdtempSync(join(tmpdir(), "install-"));
  mkdirSync(join(dir, "src/slop_code/agent_runner/agents"), { recursive: true });
  mkdirSync(join(dir, "configs/models"), { recursive: true });
  writeFileSync(join(dir, "src/slop_code/agent_runner/agents/__init__.py"), init);
  return dir;
}

test("storytree is imported once, before the harness reads its registry, however often it is installed", () => {
  const dir = checkout();
  installAgent(dir);
  installAgent(dir);
  const agents = join(dir, "src/slop_code/agent_runner/agents");
  const lines = readFileSync(join(agents, "__init__.py"), "utf8").split("\n");
  const at = lines.flatMap((line, index) => (line.includes("agents.storytree import") ? [index] : []));
  assert.equal(at.length, 1);
  assert.ok(at[0] < lines.findIndex((line) => line.startsWith("union")));
  assert.equal(realpathSync(join(agents, "storytree")), join(root, "harness/storytree"));
  assert.equal(realpathSync(join(dir, "configs/models/opus-5.5.yaml")), join(root, "harness/opus-5.5.yaml"));
});

test("a harness that is not laid out as the pinned one is refused, and its own files are never replaced", () => {
  assert.throws(() => installAgent(checkout("import a\n")), /no place to register storytree/);
  const dir = checkout();
  writeFileSync(join(dir, "configs/models/opus-5.5.yaml"), "theirs");
  assert.throws(() => installAgent(dir), /not replacing it/);
  assert.equal(readFileSync(join(dir, "configs/models/opus-5.5.yaml"), "utf8"), "theirs");
});

test("storytree and the factory are pinned at full commits, a home path read from this machine's home", () => {
  const pins = JSON.parse(readFileSync(join(root, "scripts/storytree-pins.json"), "utf8"));
  assert.deepEqual(Object.keys(pins).sort(), ["pinned/factory", "pinned/storytree"]);
  for (const { commit } of Object.values(pins)) assert.match(commit, /^[0-9a-f]{40}$/);
  const resolved = atHome(pins, "/home/someone");
  assert.equal(resolved["pinned/factory"].repo, "/home/someone/.storytree/your-factory");
  assert.equal(resolved["pinned/storytree"].repo, "https://github.com/storytree-ai/storytree.git");
});

test("the factory finds the pinned storytree beside it wherever the two are mounted", () => {
  const pinned = mkdtempSync(join(tmpdir(), "pinned-"));
  mkdirSync(join(pinned, "factory"));
  mkdirSync(join(pinned, "storytree"));
  linkStorytree(pinned);
  linkStorytree(pinned);
  assert.equal(realpathSync(join(pinned, "factory/storytree")), realpathSync(join(pinned, "storytree")));
});

test("an install that fails stops the fetch, naming the step", async () => {
  await run("true", [], tmpdir());
  await assert.rejects(run("false", ["x"], tmpdir()), /false x in .* exited 1/);
});
