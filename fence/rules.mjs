// The answer-key fence's one list of forbidden places: the benchmark's repository and package, its
// problem catalog, any problem's tests or solutions, the tests the verifier copies in, and its output.

// Matched against the text lowercased, with runs of whitespace and underscores read as hyphens.
const NAMED = [
  [/scb-?problems/, "SlopCodeBench's problem repository"],
  [/slop-code/, "SlopCodeBench's repository or package"],
  [/sprocketlab|gabeorlanski/, "SlopCodeBench's GitHub owners"],
  [/scbench/, "SlopCodeBench's catalog or its environment variables"],
  [/\.evaluation-tests/, "the tests the verifier copies into its workspace"],
  [/test-checkpoint-/, "a checkpoint's hidden test suite"],
  [/evaluation\.json|reports\.parquet|checkpoint-results\.jsonl|overall-quality\.json|quality-analysis/, "the verifier's output"],
];

// Matched against the text lowercased: a folder named solution or solutions, beside a slash.
const SOLUTIONS = /(^|\/)solutions?\/|\/solutions?($|[\s'"`;|&)])/;

export function forbiddenIn(text) {
  const lower = text.toLowerCase();
  const normal = lower.replace(/[\s_]+/g, "-");
  for (const [pattern, what] of NAMED) if (pattern.test(normal)) return what;
  if (SOLUTIONS.test(lower)) return "a problem's solutions";
  return null;
}

// The fields of each tool's input that name a place to read, search, write, run or fetch. A tool's
// content (what Write writes, what Edit puts in) is the agent's own code and is not scanned.
export const PLACE_FIELDS = {
  Read: ["file_path"],
  Write: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Grep: ["path", "glob"],
  Glob: ["path", "pattern"],
  LS: ["path"],
  Bash: ["command"],
  WebFetch: ["url"],
  WebSearch: ["query"],
};

export function refusal(toolName, toolInput) {
  for (const field of PLACE_FIELDS[toolName] ?? []) {
    const value = toolInput?.[field];
    if (typeof value !== "string") continue;
    const what = forbiddenIn(value);
    if (what) return `${toolName} ${field} names ${what}`;
  }
  return null;
}
