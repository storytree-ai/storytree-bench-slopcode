#!/usr/bin/env node
// Adds storytree to a SlopCodeBench checkout: a link to harness/storytree among its agents, the
// import that registers it, and a link to the model it runs. Safe to repeat.
// install-agent.mjs [harness checkout], slop-code-bench/ by default.
import { lstatSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const AFTER = "from slop_code.agent_runner.registry import iter_agent_config_types\n";
const IMPORT = "from slop_code.agent_runner.agents.storytree import StorytreeAgent, StorytreeConfig  # noqa: F401\n";

function link(target, path) {
  const there = lstatSync(path, { throwIfNoEntry: false });
  if (there && !there.isSymbolicLink()) throw new Error(`${path} is the harness's own: not replacing it`);
  if (there) rmSync(path);
  symlinkSync(target, path);
}

export function installAgent(checkout) {
  const agents = join(checkout, "src/slop_code/agent_runner/agents");
  const init = join(agents, "__init__.py");
  const text = readFileSync(init, "utf8");
  if (!text.includes(IMPORT)) {
    if (!text.includes(AFTER)) throw new Error(`${init} is not the pinned harness's: no place to register storytree`);
    // Before the harness builds its union of agent configs, just below its imports.
    writeFileSync(init, text.replace(AFTER, AFTER + IMPORT));
  }
  link(join(root, "harness/storytree"), join(agents, "storytree"));
  link(join(root, "harness/opus-5.5.yaml"), join(checkout, "configs/models/opus-5.5.yaml"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) installAgent(resolve(process.argv[2] ?? join(root, "slop-code-bench")));
