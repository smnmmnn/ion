/** On-screen view of the improvement list: `npm run feedback` (add `-- --all` for closed items too). */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../src/config.js";
import type { Feedback, ImproveMode } from "../src/feedback.js";

const file = join(config.home, "feedback.json");
if (!existsSync(file)) {
  console.log("No feedback yet. Say \"hey Ion, feedback: …\" to add some.");
  process.exit(0);
}
const { mode, items } = JSON.parse(readFileSync(file, "utf8")) as { mode: ImproveMode; items: Feedback[] };
const all = process.argv.includes("--all");
const closed = new Set(["merged", "declined", "noted", "parked"]);
const shown = items.filter((f) => all || !closed.has(f.status)).sort((a, b) => b.score - a.score);

console.log(`Improve mode: ${mode}. ${shown.length} of ${items.length} items${all ? "" : " (open only; --all for the rest)"}.\n`);
for (const f of shown) {
  console.log(`${f.id.padEnd(4)} P${f.priority} ${String(f.score).padStart(2)}  ${f.status.padEnd(9)} ${f.kind.padEnd(11)} ${f.summary}`);
  console.log(`      "${f.what}"`);
  if (f.branch) console.log(`      branch ${f.branch}${f.taskId ? `, task ${f.taskId}` : ""}${f.costUsd ? `, $${f.costUsd.toFixed(2)}` : ""}`);
  if (f.protectedTouched?.length) console.log(`      ⚠ changes protected files: ${f.protectedTouched.join(", ")}`);
  if (f.outcome) console.log(`      ${f.outcome.split("\n")[0].slice(0, 160)}`);
}
