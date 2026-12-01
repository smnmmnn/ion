/**
 * Each conversation's numbers, on screen, and any voice-error alarm Ion would file.
 * For what actually went wrong, run the ion-review skill (skills/ion-review).
 *
 *   npm run retro                       # the last 5 conversations
 *   npm run retro -- <id|file> ...      # those conversations
 *   npm run retro -- --all              # every conversation in ~/.ion/sessions
 *   npm run retro -- --apply [--all|<id> ...]   # file the alarms, through the running ion-core
 *
 * Without --apply nothing is written. --apply asks the running ion-core to do it (POST /retro),
 * so the improvement list has one writer.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { config } from "../src/config.js";
import { analyze } from "../src/retro.js";
import { readEvents } from "../src/transcript.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { all: { type: "boolean" }, apply: { type: "boolean" } } });
const dir = join(config.home, "sessions");
const resolve = (s: string) => (s.includes("/") ? s : join(dir, `${s.replace(/\.jsonl$/, "")}.jsonl`));
const all = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().map((f) => join(dir, f)) : [];
const files = positionals.length ? positionals.map(resolve) : values.all ? all : all.slice(-5);

if (values.apply) {
  const token = readFileSync(join(config.home, "token"), "utf8").trim();
  const res = await fetch(`http://127.0.0.1:${config.port}/retro`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(values.all && !positionals.length ? { all: true } : { sessions: files.map((f) => basename(f, ".jsonl")) }),
  }).catch((err) => {
    console.error(`ion-core isn't reachable on port ${config.port} (${err}). Start it with npm start, or leave out --apply to just look.`);
    process.exit(1);
  });
  console.log(JSON.stringify(await res.json(), null, 2));
  process.exit(res.ok ? 0 : 1);
}

for (const file of files) {
  if (!existsSync(file)) {
    console.log(`${file}: not found`);
    continue;
  }
  const id = basename(file, ".jsonl");
  const { metrics: m, findings } = analyze(readEvents(file), id);
  const latency = m.turnLatencyP50 !== undefined ? `reply ${m.turnLatencyP50}/${m.turnLatencyP90} ms (median/slowest tenth)` : "reply time not measured";
  const hits = Object.entries(m.ruleHits).map(([rule, n]) => `${rule} ${n}`).join(", ");
  console.log(`${id}  ${m.backend ?? "?"}  ${m.userTurns} turns, ${latency}, ${m.interrupted} interrupted, ${m.toolErrors} tool errors, ${m.voiceErrors} voice errors${hits ? `\n   rule hits: ${hits}` : ""}`);
  for (const f of findings) console.log(`   ${f.kind.padEnd(11)} ${f.summary}\n               ${f.evidence}`);
}
console.log("\nNothing filed. Add --apply to file any alarms through the running ion-core. To find what went wrong, run the ion-review skill.");
