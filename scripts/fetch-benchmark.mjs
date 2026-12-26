#!/usr/bin/env node
// Fetches SlopCodeBench's harness and its problems into this repository's git-ignored folders, each
// checked out at its pinned commit (benchmark-pins.json). Refuses a folder git would track, so the
// benchmark's tests and solutions can never be committed. Name a folder to fetch it alone.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

// pins: folder -> {repo, commit}; each folder is fetched under root, the repository's checkout.
export function fetchBenchmark(root, pins) {
  for (const [folder, { repo, commit }] of Object.entries(pins)) {
    try {
      git(["check-ignore", "-q", `${folder}/`], root);
    } catch {
      throw new Error(`${folder}/ is not git-ignored: refusing to fetch the benchmark where git would track it`);
    }
    const target = join(root, folder);
    if (!existsSync(target)) git(["clone", "--quiet", "--no-checkout", repo, target], root);
    git(["fetch", "--quiet", "origin", commit], target);
    git(["checkout", "--quiet", "--detach", commit], target);
    const head = git(["rev-parse", "HEAD"], target).trim();
    if (head !== commit) throw new Error(`${folder} is at ${head}, not the pinned ${commit}`);
    console.log(`${folder} at ${commit}`);
  }
}

export function chosen(pins, folders) {
  const unknown = folders.filter((folder) => !(folder in pins));
  if (unknown.length > 0) throw new Error(`no pin for ${unknown.join(", ")}: the pinned folders are ${Object.keys(pins).join(", ")}`);
  return folders.length === 0 ? pins : Object.fromEntries(folders.map((folder) => [folder, pins[folder]]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pins = JSON.parse(readFileSync(new URL("./benchmark-pins.json", import.meta.url), "utf8"));
  fetchBenchmark(fileURLToPath(new URL("..", import.meta.url)), chosen(pins, process.argv.slice(2)));
}
