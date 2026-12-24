#!/usr/bin/env node
// The answer-key fence on the mount layout: refuses any mount into the agent's container whose host
// folder is, holds or sits inside a forbidden place, or whose host or container path names one.
// As a command: {mounts, forbidden} as JSON on stdin, exit 1 with each violation on stderr.
import { resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { forbiddenIn } from "./rules.mjs";

const within = (inner, outer) => {
  const rel = relative(outer, inner);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

// mounts: host path -> container path, or {bind, mode}, as SlopCodeBench's runtimes take them.
// forbidden: the host folders of the benchmark's clone, the problems, the catalog and run outputs.
export function mountViolations(mounts, forbidden) {
  const violations = [];
  for (const [host, target] of Object.entries(mounts)) {
    const bind = typeof target === "string" ? target : target.bind;
    const hostPath = resolve(host);
    const place = forbidden.map((f) => resolve(f)).find((f) => within(hostPath, f) || within(f, hostPath));
    const named = forbiddenIn(hostPath) ?? forbiddenIn(bind);
    const reason = place ? `${hostPath} overlaps ${place}` : named && `${host} -> ${bind} names ${named}`;
    if (reason) violations.push({ host, bind, reason });
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let stdin = "";
  for await (const chunk of process.stdin) stdin += chunk;
  const { mounts, forbidden } = JSON.parse(stdin);
  const violations = mountViolations(mounts, forbidden);
  for (const v of violations) process.stderr.write(`Refused by the answer-key fence: ${v.reason}\n`);
  process.exit(violations.length ? 1 : 0);
}
