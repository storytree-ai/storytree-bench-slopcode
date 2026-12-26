# The answer-key fence

The agent under test (storytree's agents, in SlopCodeBench's container) must never read SlopCodeBench's
repository, any problem's `tests/` or `solutions/`, the hidden suites the verifier runs, or the verifier's
output. Two layers keep it so, both built before the first run (ADR-1411 D2):

1. **The mount layout** (`fence/mounts.mjs`): nothing forbidden is ever mounted or copied into the agent's
   container. This is the fence; the hook is a second line.
2. **The refusing hook** (`fence/hook.mjs`, wired by `fence/settings.mjs`): a Claude Code PreToolUse hook on
   Read, Write, Edit, MultiEdit, NotebookEdit, Grep, Glob, LS, Bash, WebFetch and WebSearch that refuses a call
   whose path, pattern, command, URL or query names a forbidden place (`fence/rules.mjs`). A string check
   cannot catch an obfuscated shell command; it catches the plain read and the plain fetch.

`test/fence-hook.test.mjs` and `test/fence-mounts.test.mjs` prove both red: each forbidden read, write,
search, command, fetch and mount refused, the workspace, its static inputs and storytree's checkout allowed.
The smoke run proves them live.

## The benchmark, pinned

`node scripts/fetch-benchmark.mjs` (`pnpm fetch-benchmark`) clones the harness and the problems into
`slop-code-bench/` and `scb-problems/`, checked out at the commits in `scripts/benchmark-pins.json`
(SprocketLab/slop-code-bench `de70a479`, gabeorlanski/scb-problems `9cd9ca3a`, the ones research read). It
refuses a folder git would track. `test/benchmark-pins.test.mjs` holds the pins, checks both folders are
git-ignored and that no tracked file is the benchmark's, a problem's tests or solutions, or a verifier's output.

## Where the harness keeps them during a run (slop-code-bench at de70a479)

- **Problems.** Read from `SCBENCH_PROBLEMS_PATH` when set, else the managed catalog at
  `$SCBENCH_HOME/problems` (default `~/.cache/scbench/problems`, `src/slop_code/problem_catalog.py`). Each
  problem folder holds `config.yaml`, `checkpoint_N.md`, `files/` (static inputs), `tests/` and
  `solution/` or `solutions/`. All on the host.
- **The agent's workspace.** A host `tempfile.TemporaryDirectory()` (`src/slop_code/execution/workspace.py`),
  bind-mounted read-write at the environment's `workdir` (`/workspace`,
  `src/slop_code/execution/docker_runtime/exec.py` `_build_volumes`). In agent inference only the problem's
  `static_assets` are copied in (`file_backup`: `files/` → `/workspace/files`); never `tests/` or `solutions/`.
  The previous checkpoint's snapshot is restored into it between checkpoints.
- **The spec.** `checkpoint_N.md` reaches the agent only inside the prompt (`configs/prompts/*.jinja`,
  `{{ spec }}`); the file itself is not copied in.
- **The agent's other mounts.** The Claude Code agent adds one: a host temp `claude_home` holding the
  `settings.json` written from the agent config's `settings`, bound read-write at `~/.claude`
  (`src/slop_code/agent_runner/agents/claude_code/agent.py` `_prepare_mounts`). Static assets may also be
  bound read-only under `/static`.
- **The hidden tests.** Evaluation builds a separate temp workspace from the checkpoint's snapshot
  (`Session.from_environment_spec(..., is_agent_infer=False)`, `src/slop_code/evaluation/pytest_runner.py`)
  and copies the problem's `tests/` into `.evaluation_tests/` there, with assets in
  `.evaluation_tests/assets/`. That workspace is not the agent's and is not mounted into its container.
- **The verifier's output.** Under the run's `save_dir` (default `outputs/`, here `runs/`):
  `<problem>/checkpoint_N/` holds `snapshot/`, `evaluation.json`, `reports.parquet`, `quality_analysis/`,
  `overall_quality.json`, and the run's `checkpoint_results.jsonl`. On the host, never mounted.

So the harness's own layout already keeps the answer key out of the container. The fence's job is to keep
the plumbing from adding a mount that breaks that.

## What the plumbing must keep for the fence to hold

- **Mount only** the workspace (the harness's), the `claude_home` (the harness's), and storytree's own parts
  read-only (the pinned storytree checkout, the factory for the quality review, this adapter's `fence/`).
  Never `slop-code-bench/`, `scb-problems/`, `$SCBENCH_HOME` or a folder holding them (not the home folder,
  not this repository's root, since both clones sit in it), nor `runs/`.
- **Check every mount before the container starts**: pass the agent's mounts and the forbidden host folders
  (the two clones, `$SCBENCH_HOME`, the run's output folder) to `mountViolations`, or
  `node fence/mounts.mjs` with `{"mounts": …, "forbidden": […]}` on stdin, and refuse to start on exit 1.
- **Wire the hook**: merge `fenceSettings("<container path of fence/hook.mjs>")` into the agent config's
  `settings`, so it lands in the container's `~/.claude/settings.json`; mount `fence/` read-only so the agent
  cannot edit its own fence; keep Node in the image (the hook is plain Node, no packages). Every agent
  storytree starts in the container (red, green, reviewers) runs under that settings file, so each is fenced.
- **Pass no forbidden environment**: no `SCBENCH_HOME`, `SCBENCH_PROBLEMS_PATH` or `SCBENCH_ASSET*` into the
  agent's container.
- **Use the `docker` environment, never `local`.** A `local` environment (`configs/environments/local-py.yaml`,
  `type: local`, `include_os_env: true`) runs the agent on the host as the invoking user, with the host's
  environment: the catalog, both clones and `runs/` are all readable, and the Claude Code agent writes no
  `settings.json` at all outside Docker (`setup` calls `_prepare_mounts` only for a `DockerEnvironmentSpec`),
  so not even the hook would be installed. Running on the host is possible, but unfenced.
- **Do not concurrently evaluate into a mounted folder**: `concurrent_evaluation` writes to `save_dir`, which
  must stay unmounted.
