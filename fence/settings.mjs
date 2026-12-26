// The Claude Code settings that put the answer-key fence's hook before every tool it guards. The
// plumbing merges these into the agent config's `settings`, which the harness writes to the
// container's ~/.claude/settings.json.
import { PLACE_FIELDS } from "./rules.mjs";

export const FENCED_TOOLS = Object.keys(PLACE_FIELDS);

export function fenceSettings(hookPath) {
  return {
    hooks: {
      PreToolUse: [
        { matcher: FENCED_TOOLS.join("|"), hooks: [{ type: "command", command: `node ${hookPath}` }] },
      ],
    },
  };
}
