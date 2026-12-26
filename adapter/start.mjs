#!/usr/bin/env node
// Readies the container for one checkpoint: the relay to the run's library, the workspace's git
// history, and its storytree project. Every step is safe to repeat.
// start.mjs <checkpoint> <project> <library port> <library socket>
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// Kept out of the workspace's history, not of the measured snapshot: the harness decides that.
const UNTRACKED = [".venv/", "venv/", "__pycache__/", ".pytest_cache/", ".pgtest/"];

// The checkpoint's branch, cut from a main that holds everything the checkpoints before it left,
// merged by the agent or not.
export function startCheckpoint(workspace, checkpoint) {
  const git = (...args) => execFileSync("git", args, { cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
  const branch = `checkpoint-${checkpoint}`;
  if (!existsSync(join(workspace, ".git"))) git("init", "--quiet", "--initial-branch=main");
  const exclude = join(workspace, ".git", "info", "exclude");
  mkdirSync(join(workspace, ".git", "info"), { recursive: true });
  const excluded = existsSync(exclude) ? readFileSync(exclude, "utf8").split("\n") : [];
  appendFileSync(exclude, UNTRACKED.filter((path) => !excluded.includes(path)).map((path) => `${path}\n`).join(""));
  git("add", "--all");
  const born = git("rev-list", "--all", "--max-count=1") !== "";
  if (!born || git("status", "--porcelain") !== "") git("commit", "--quiet", "--allow-empty", "-m", `Before checkpoint ${checkpoint}`);
  const left = git("branch", "--show-current");
  if (left !== "main") {
    git("checkout", "--quiet", "main");
    git("merge", "--quiet", "--no-edit", left);
  }
  git("checkout", "--quiet", "-B", branch);
}

const answers = (port) =>
  new Promise((done) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => (socket.destroy(), done(true)));
    socket.once("error", () => done(false));
  });

async function startRelay(port, socket) {
  if (await answers(port)) return;
  spawn(process.execPath, [fileURLToPath(new URL("relay.mjs", import.meta.url)), String(port), socket], { detached: true, stdio: "ignore" }).unref();
  for (let tries = 0; tries < 50; tries += 1) {
    if (await answers(port)) return;
    await sleep(100);
  }
  throw new Error(`the run's library does not answer on 127.0.0.1:${port}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , checkpoint, project, port, socket] = process.argv;
  const workspace = process.cwd();
  const storytree = (...args) => execFileSync("storytree", args, { cwd: workspace, stdio: ["ignore", "inherit", "inherit"] });
  await startRelay(Number(port), socket);
  if (!existsSync(join(workspace, ".storytree", "project.json"))) storytree("doctor", "--set-up", project);
  storytree("settings", "set", "module", "micks-dev-loop", "plugin", "micks-dev-loop");
  storytree("settings", "set", "idle-after", "1m");
  startCheckpoint(workspace, Number(checkpoint));
}
