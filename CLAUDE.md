# Working on storytree-bench-slopcode

This repository holds the adapter that runs storytree as the agent inside SlopCodeBench's harness
(github.com/SprocketLab/slop-code-bench), so storytree can be scored on it. It is built by agents for Mick.
Its plan lives in the storytree project `storytree-bench-slopcode` (`.storytree/project.json`), so read the
increment you are driving before you start; the design it builds on is storytree's research record
research_72e6a449449b.

- **No answer key ever goes in git.** SlopCodeBench's problem folders hold `tests/` and `solutions/`: never
  commit them, its hidden test suites, a verifier's output or anything derived from them. Clones of the
  benchmark and run outputs live outside git (`.gitignore` keeps `slop-code-bench/`, `scb-problems/` and
  `runs/` out). The agent under test never reads them during a run.
- **This repository is public.** Nothing else publishes: no GitHub Pages, no host, no leaderboard submission
  without Mick's word.
- **No hill climbing.** Never tune storytree's guidance, placement rules or prompts against SlopCodeBench
  scores and rerun; report results and leave tuning to Mick.
- **Work through without stopping for approval.** The checks and CI are the gates. Stop only for a real
  decision only Mick can make.
- **Land work by a non-draft pull request** on storytree-ai/storytree-bench-slopcode; CI merges it through the
  merge queue.
- **Test:** `pnpm test`. On a clean tree it also keeps the run where storytree's code review reads it (`scripts/record-test-run.mjs`), so commit before running it for a review.
