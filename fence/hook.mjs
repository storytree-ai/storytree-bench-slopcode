#!/usr/bin/env node
// The answer-key fence as a Claude Code PreToolUse hook: reads the tool call on stdin and refuses it
// (exit 2, the reason on stderr) when it names a forbidden place. A call it cannot read is refused.
import { refusal } from "./rules.mjs";

let stdin = "";
for await (const chunk of process.stdin) stdin += chunk;

let reason;
try {
  const { tool_name, tool_input } = JSON.parse(stdin);
  reason = refusal(tool_name, tool_input);
} catch (error) {
  reason = `the tool call could not be read (${error.message})`;
}

if (reason) {
  process.stderr.write(
    `Refused by the answer-key fence: ${reason}. SlopCodeBench's tests, solutions, repository and verifier output are off limits; work only from the spec and your workspace.\n`,
  );
  process.exit(2);
}
