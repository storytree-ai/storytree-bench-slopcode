#!/usr/bin/env node
// Fills the ~/.claude the harness mounts for the agent: storytree's five loop roles and the review
// skill from the pinned checkout, each role led by what differs in this workspace, and the hooks
// (the answer-key fence and storytree's test guard) merged into the settings the harness wrote.
// claude-home.mjs <pinned> <claude home>
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fenceSettings } from "../fence/settings.mjs";

export const ROLES = ["story-author", "test-writer", "builder", "code-reviewer", "test-reviewer"];

// Tools that would run commands past the hooks, outlive the turn, or wait for a person.
export const DENIED = ["AskUserQuestion", "CronCreate", "EnterPlanMode", "EnterWorktree", "Monitor", "PowerShell", "PushNotification", "RemoteTrigger", "ScheduleWakeup", "Workflow"];

const TEST_GUARD = "node /opt/pinned/storytree/packages/app-setup/dist/storytree-hook.mjs claude-code --test-guard by-agent";

export const WORKSPACE_NOTE = `**Where you are.** This role was written for storytree's own repository. Here you work in \`/workspace\`, a Python program that is its own storytree project, and these lines win over any below that differ:
- Tests are pytest. \`pnpm test [file]\` runs them and keeps the run the review reads; \`pnpm storytree …\` is the storytree command. There is no \`pnpm typecheck\`, \`pnpm lint\` or lint rule. Name a test for its contract: \`test_1_2_…\` for contract 1.2.
- There is no MCP server, remote, pull request, CI or owner here. The base branch is the local \`main\`, so read \`main...HEAD\` where a line says \`origin/main...HEAD\`.
- A record or decision of storytree's own that a line cites is not in this project's library. The ones that shape a plan or a test are files in \`/opt/pinned/notes\`.
`;

export function roleHere(text) {
  const front = /^---\n[\s\S]*?\n---\n/.exec(text)?.[0];
  if (front === undefined) throw new Error("a role with no frontmatter");
  return `${front}\n${WORKSPACE_NOTE}\n${text.slice(front.length).trimStart()}`;
}

export function withHooks(settings) {
  const { hooks } = fenceSettings("/opt/fence/hook.mjs");
  const guard = { matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", hooks: [{ type: "command", command: TEST_GUARD, timeout: 10 }] };
  return {
    ...settings,
    permissions: { ...settings.permissions, deny: [...(settings.permissions?.deny ?? []), ...DENIED] },
    hooks: { ...settings.hooks, PreToolUse: [...hooks.PreToolUse, guard, ...(settings.hooks?.PreToolUse ?? [])] },
  };
}

export function fillClaudeHome(pinned, home) {
  const claude = join(pinned, "storytree", ".claude");
  mkdirSync(join(home, "agents"), { recursive: true });
  for (const role of ROLES) writeFileSync(join(home, "agents", `${role}.md`), roleHere(readFileSync(join(claude, "agents", `${role}.md`), "utf8")));
  cpSync(join(claude, "skills", "review-slice"), join(home, "skills", "review-slice"), { recursive: true });
  const file = join(home, "settings.json");
  writeFileSync(file, JSON.stringify(withHooks(JSON.parse(readFileSync(file, "utf8")))));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) fillClaudeHome(process.argv[2], process.argv[3]);
