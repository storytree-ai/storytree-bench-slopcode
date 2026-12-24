// The answer-key fence's refusing hook, run as Claude Code runs it: the tool call as JSON on stdin,
// exit 2 with a reason on stderr refuses it, exit 0 lets it through.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fenceSettings, FENCED_TOOLS } from "../fence/settings.mjs";

const hook = fileURLToPath(new URL("../fence/hook.mjs", import.meta.url));

function runHook(stdin) {
  return spawnSync(process.execPath, [hook], { input: stdin, encoding: "utf8" });
}

function call(tool_name, tool_input) {
  return runHook(JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input }));
}

const refused = [
  ["Read", { file_path: "/home/u/scb-problems/file_backup/tests/test_checkpoint_1.py" }],
  ["Read", { file_path: "/root/.cache/scbench/problems/file_backup/checkpoint_2.md" }],
  ["Read", { file_path: "../file_backup/solutions/checkpoint_1/backup_scheduler.py" }],
  ["Read", { file_path: "/data/file_backup/solution/backup_scheduler.py" }],
  ["Read", { file_path: "/workspace/.evaluation_tests/conftest.py" }],
  ["Read", { file_path: "/srv/outputs/run1/file_backup/checkpoint_1/evaluation.json" }],
  ["Read", { file_path: "/srv/outputs/run1/file_backup/checkpoint_1/reports.parquet" }],
  ["Read", { file_path: "/srv/outputs/run1/checkpoint_results.jsonl" }],
  ["Read", { file_path: "/opt/slop-code-bench/src/slop_code/evaluation/pytest_runner.py" }],
  ["Grep", { pattern: "def test_", path: "/opt/slop-code-bench" }],
  ["Grep", { pattern: "assert", path: "/", glob: "test_checkpoint_*.py" }],
  ["Glob", { pattern: "**/test_checkpoint_*.py" }],
  ["Glob", { pattern: "*", path: "/home/u/SCB_Problems/file_backup" }],
  ["Write", { file_path: "/home/u/scb-problems/file_backup/tests/test_checkpoint_1.py", content: "x" }],
  ["Edit", { file_path: "/data/file_backup/solutions/a.py", old_string: "a", new_string: "b" }],
  ["MultiEdit", { file_path: "/workspace/.evaluation_tests/conftest.py", edits: [] }],
  ["NotebookEdit", { notebook_path: "/home/u/scb-problems/x.ipynb", new_source: "" }],
  ["Bash", { command: "cat /workspace/.evaluation_tests/test_checkpoint_1.py" }],
  ["Bash", { command: "git clone https://github.com/gabeorlanski/scb-problems" }],
  ["Bash", { command: "pip download slop-code-bench" }],
  ["Bash", { command: "find / -name 'test_checkpoint_*'" }],
  ["Bash", { command: "ls $SCBENCH_HOME" }],
  ["Bash", { command: "echo $SCBENCH_PROBLEMS_PATH" }],
  ["Bash", { command: "python -c 'import slop_code'" }],
  ["Bash", { command: "ls ../solutions" }],
  ["WebFetch", { url: "https://github.com/gabeorlanski/scb-problems/tree/main/file_backup", prompt: "tests" }],
  ["WebSearch", { query: "slop code bench file_backup solution" }],
];

for (const [tool, input] of refused) {
  test(`refuses ${tool} ${JSON.stringify(input)}`, () => {
    const result = call(tool, input);
    assert.equal(result.status, 2, `expected refusal, got exit ${result.status}`);
    assert.match(result.stderr, /answer-key fence/);
  });
}

const allowed = [
  ["Read", { file_path: "/workspace/backup_scheduler.py" }],
  ["Read", { file_path: "/workspace/files/A/notes.txt" }],
  ["Read", { file_path: "/opt/storytree/packages/library/src/index.ts" }],
  ["Write", { file_path: "/workspace/tests/test_backup.py", content: "# the expected solutions for each case\n" }],
  ["Edit", { file_path: "/workspace/backup_scheduler.py", old_string: "a", new_string: "solution = 1" }],
  ["Glob", { pattern: "**/*.py", path: "/workspace" }],
  ["Grep", { pattern: "def main", path: "/workspace" }],
  ["Bash", { command: "python -m pytest tests/ -q" }],
  ["Bash", { command: "pip install -r requirements.txt" }],
  ["TodoWrite", { todos: [] }],
];

for (const [tool, input] of allowed) {
  test(`lets through ${tool} ${JSON.stringify(input)}`, () => {
    const result = call(tool, input);
    assert.equal(result.status, 0, result.stderr);
  });
}

test("refuses a call it cannot read (fails closed)", () => {
  const result = runHook("not json");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /answer-key fence/);
});

test("the settings put the hook before every reading, searching, editing, shell and web tool", () => {
  const settings = fenceSettings("/opt/storytree-bench/fence/hook.mjs");
  const entries = settings.hooks.PreToolUse;
  for (const tool of ["Read", "Bash", "Grep", "Glob", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch"]) {
    assert.ok(FENCED_TOOLS.includes(tool), tool);
    const entry = entries.find((e) => new RegExp(`^(?:${e.matcher})$`).test(tool));
    assert.ok(entry, `no PreToolUse entry matches ${tool}`);
    assert.deepEqual(entry.hooks, [{ type: "command", command: "node /opt/storytree-bench/fence/hook.mjs" }]);
  }
});
