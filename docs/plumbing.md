# The plumbing: storytree as SlopCodeBench's agent

`harness/storytree/` is an agent of SlopCodeBench's harness (`type: storytree`), a subclass of its Claude Code
agent. For each problem it starts one container and one library; for each checkpoint it runs headless Claude
Code in that container with storytree's command, roles and hooks and the brief in `harness/brief.jinja`.
[fence.md](fence.md) says what it must never reach.

## Setting up a machine

Needs rootless Docker, Node 24, pnpm and `uv`.

```sh
pnpm install
pnpm fetch-benchmark    # the harness and the problems, at their pins
pnpm harness            # the harness's Python environment, with storytree installed as its agent
pnpm fetch-storytree    # pinned/: storytree, the factory (private: from this machine's checkout), the rules
```

The pins are `scripts/benchmark-pins.json` and `scripts/storytree-pins.json`. `pinned/notes/` holds the
placement rules and principles as storytree's library has them when `fetch-storytree` runs.

## Running a problem

From `slop-code-bench/`, with `CLAUDE_CODE_OAUTH_TOKEN` set:

```sh
export DOCKER_HOST=unix:///run/user/1000/docker.sock SCBENCH_PROBLEMS_PATH=$PWD/../scb-problems
uv run --no-dev slop-code run --agent ../harness/agent.yaml --environment ../harness/environment.yaml \
  --prompt ../harness/brief.jinja --model claude_code_oauth/opus-5.5 --problem file_backup \
  thinking=high save_dir=../runs
```

The first run builds the harness's base image (about 20 minutes on the Mint box) and the agent's on top of it.
This spends money. Nothing in this repository's tests does.

## The parts

| Part | Where | What it does |
|---|---|---|
| Agent class | `harness/storytree/agent.py` | Starts the library, checks every mount against the fence before the container exists, readies and runs each checkpoint, accounts for it |
| Image | `harness/storytree/docker.j2` | The harness's Python image with Node 24 and a pinned Claude Code |
| Library | `host/library.mjs` | A throwaway Postgres on the host, one per problem run, kept in `~/.cache/storytree-bench/<run>/` |
| Relay | `adapter/relay.mjs` | Rootless Docker hides the host's loopback from a container, so the library crosses as a Unix socket in a mounted folder |
| Checkpoint start | `adapter/start.mjs` | The relay, `storytree doctor --set-up`, and a branch cut from everything the last checkpoint left |
| Roles and hooks | `host/claude-home.mjs` | storytree's own five role files, the test guard and the fence's hook, in the container's `~/.claude` |
| Test run | `adapter/pytest-run.mjs` | `pnpm test` in the workspace: pytest, its results kept where storytree's review looks for them |
| Accounting | `accounting.json` in each checkpoint's agent folder | Cost, tokens by model, session and subagent turns, wall clock, one entry per attempt |

## Where a run differs from storytree on its own sandbox

- The container runs as root, which rootless Docker maps to the invoking user, because the bind mounts are
  theirs. The harness evaluates in the same environment, so a hidden test that expects a permission error
  could pass or fail differently from a run as an ordinary user.
- The brief's saved-red check reads JavaScript test titles, so a review of Python tests gets the red runs
  without the match.
- Roles keep the models storytree gives them: the story-author runs Opus, the other four Sonnet.
- A checkpoint cut off by its two hours has no result from Claude Code, so its cost and tokens are the
  harness's estimate and `accounting.json` says `"complete": false`.
- `slop-code run --resume` starts a new, empty library: the plan of the checkpoints already done is not
  carried over. Run a problem through, or start it again.

## How SlopCodeBench's measures treat files

Read from the harness at `de70a479` and `scb-check` 0.1.3, which it calls for erosion, verbosity and clones,
and checked by running `scb-check` over small made-up folders.

- **Test files count.** `scb-check` reads every `*.py` in the snapshot outside a fixed list of folders
  (`.git`, virtual environments, `__pycache__`, `build`, `dist`, `node_modules`, `site-packages` and tool
  caches). Tests are in the lines of code, the clones, the rule hits and the complexity mass. So an agent that
  writes more tests is measured on more code, and tests that look alike count as clones.
- **storytree's own files do not count.** `.storytree/*.json`, `CLAUDE.md` and role files are not Python, and
  the roles and hooks live outside the workspace.
- **Code repeated across packages counts in full.** Clones are looked for over all files together, blind to
  package boundaries: any function, `if`, loop, `with`, `try` or `match` of three source lines or more whose
  shape matches another's once names and literals are set aside. Every copy's lines count, the first included.
  Two packages holding the same 4-line function under different names scored 8 cloned lines of 8 and verbosity
  1.0. Adding a test file with two alike tests made it 16 of 16.
- **What that means for the two scores.** Verbosity is the share of lines that are cloned or break a rule, so
  a helper copied into separate story packages raises it. Erosion is the share of complexity mass (complexity
  times the square root of length) in functions over complexity 10, so repetition alone does not raise it.
- `scb-check` takes its settings from the folder it is run in, not from the snapshot, and ignores inline
  "ignore" comments, so nothing the agent writes changes what is measured.
