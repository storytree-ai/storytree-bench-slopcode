#!/usr/bin/env node
// Fetches the storytree the benchmark runs (and the factory, for the quality review) into the
// git-ignored pinned/, each at its commit in storytree-pins.json, installed and with storytree's
// commands bundled. The agent's container mounts pinned/ read-only. The factory is private, so its
// pin is a commit in this machine's own checkout of it.
import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchBenchmark } from "./fetch-benchmark.mjs";

export const run = (command, args, cwd) =>
  new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", fail);
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} ${args.join(" ")} in ${cwd} exited ${code}`))));
  });

// pins: folder -> {repo, commit}, a repo under ~ read from the home folder.
export const atHome = (pins, home = homedir()) =>
  Object.fromEntries(Object.entries(pins).map(([folder, pin]) => [folder, { ...pin, repo: pin.repo.replace(/^~(?=\/)/, home) }]));

// The factory's plugins reach storytree's packages through a link beside them; a relative one also
// holds inside the container, where both sit under the one mount.
export function linkStorytree(pinned) {
  const link = join(pinned, "factory", "storytree");
  rmSync(link, { force: true });
  symlinkSync("../storytree", link);
}

// Records of storytree's own library the roles and the brief name, which a run's library does not
// hold: the placement rules as they stand, and the principles the plan and the tests answer to.
export const NOTES = {
  "placement-rules": "process_f0962225c806",
  "placement-rules-both-levels": "process_557d8eb34e43",
  "splitting-rule": "principle_67593a23b40a",
  "journey-principle": "principle_c660f3c89819",
  "no-cycle-rule": "principle_08737a12669c",
  "architecture-patterns-library": "principle_28e31a0caf09",
  "proof-walkthrough-first": "pattern_3d1ac0a1ee70",
  "test-creation-principles": "principle_049430a6e917",
  "minimum-to-green": "principle_25e8591976f5",
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const pins = JSON.parse(readFileSync(new URL("./storytree-pins.json", import.meta.url), "utf8"));
  fetchBenchmark(root, atHome(pins));
  const pinned = join(root, "pinned");
  linkStorytree(pinned);
  await Promise.all(["storytree", "factory"].map((folder) => run("pnpm", ["install", "--frozen-lockfile"], join(pinned, folder))));
  await run("node", ["--import", "tsx", "packages/app-setup/src/door/build-bins.ts"], join(pinned, "storytree"));
  mkdirSync(join(pinned, "notes"), { recursive: true });
  for (const [name, id] of Object.entries(NOTES)) {
    writeFileSync(join(pinned, "notes", `${name}.md`), execFileSync("storytree", ["library", "read", id, "--project", "storytree"], { cwd: root }));
  }
}
