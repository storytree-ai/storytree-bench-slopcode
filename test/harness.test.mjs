// The agent class, run against the pinned harness itself: agent_test.py under the harness's Python.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const python = fileURLToPath(new URL("../slop-code-bench/.venv/bin/python", import.meta.url));
const absent = existsSync(python) || process.env.CI ? false : "other: the harness is not installed here (pnpm harness)";

test("storytree is an agent of the pinned harness", { skip: absent }, () => {
  const ran = spawnSync(python, [fileURLToPath(new URL("harness/agent_test.py", import.meta.url))], { encoding: "utf8" });
  assert.equal(ran.status, 0, `${ran.error ?? ""}${ran.stdout}${ran.stderr}`);
});
