// The ~/.claude the agent runs under: storytree's roles as pinned, led by what differs here, and both
// hooks in the settings the harness wrote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fillClaudeHome, roleHere, ROLES, WORKSPACE_NOTE } from "../host/claude-home.mjs";

test("the five roles and the review skill are written, and the harness's settings keep their own fields beside both hooks", () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-home-"));
  const claude = join(dir, "pinned/storytree/.claude");
  mkdirSync(join(claude, "agents"), { recursive: true });
  mkdirSync(join(claude, "skills/review-slice"), { recursive: true });
  for (const role of [...ROLES, "librarian-curator"]) writeFileSync(join(claude, "agents", `${role}.md`), `---\nname: ${role}\nmodel: sonnet\n---\n\n# ${role}\n`);
  writeFileSync(join(claude, "skills/review-slice/SKILL.md"), "steps\n");
  const home = join(dir, "home");
  mkdirSync(home);
  writeFileSync(join(home, "settings.json"), JSON.stringify({
    env: { A: "1" },
    alwaysThinkingEnabled: true,
    permissions: { allow: ["Read"], deny: ["Theirs"] },
    hooks: { PreToolUse: [{ matcher: "LS", hooks: [{ type: "command", command: "theirs" }] }], Stop: [] },
  }));

  fillClaudeHome(join(dir, "pinned"), home);

  assert.deepEqual(readdirSync(join(home, "agents")).sort(), ["builder.md", "code-reviewer.md", "story-author.md", "test-reviewer.md", "test-writer.md"]);
  assert.equal(readFileSync(join(home, "agents/builder.md"), "utf8"), `---\nname: builder\nmodel: sonnet\n---\n\n${WORKSPACE_NOTE}\n# builder\n`);
  assert.equal(readFileSync(join(home, "skills/review-slice/SKILL.md"), "utf8"), "steps\n");
  const settings = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
  assert.deepEqual(settings.env, { A: "1" });
  assert.equal(settings.alwaysThinkingEnabled, true);
  assert.deepEqual(settings.permissions.deny, [
    "Theirs", "AskUserQuestion", "CronCreate", "EnterPlanMode", "EnterWorktree", "Monitor", "PowerShell", "PushNotification", "RemoteTrigger", "ScheduleWakeup", "Workflow",
  ]);
  assert.deepEqual(settings.permissions.allow, ["Read"]);
  assert.deepEqual(settings.hooks.Stop, []);
  const commandsFor = (tool) => settings.hooks.PreToolUse.filter(({ matcher }) => new RegExp(`^(?:${matcher})$`).test(tool)).flatMap(({ hooks }) => hooks.map(({ command }) => command));
  const guard = "node /opt/pinned/storytree/packages/app-setup/dist/storytree-hook.mjs claude-code --test-guard by-agent";
  assert.deepEqual(commandsFor("Read"), ["node /opt/fence/hook.mjs"]);
  assert.deepEqual(commandsFor("LS"), ["node /opt/fence/hook.mjs", "theirs"]);
  for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash"]) assert.deepEqual(commandsFor(tool), ["node /opt/fence/hook.mjs", guard], tool);
});

test("a role with no frontmatter is refused, since Claude Code would not load it", () => {
  assert.throws(() => roleHere("# builder\n"), /no frontmatter/);
});
