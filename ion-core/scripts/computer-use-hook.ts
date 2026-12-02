// Claude Code PreToolUse hook for computer use in on-screen sessions ("my controls"). ion-core puts it
// in the session's --settings (src/computer-use.ts, onScreenSettings) with the mode as the argument.
// Reads the tool call on stdin and prints allow, deny or ask. Any failure denies.
import { hookDecision, loadAllowlist, parseMode } from "../src/computer-use.js";

const deny = (reason: string) =>
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));

try {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  const { mode, warning } = parseMode(process.argv[2] ?? "off");
  if (warning) deny(warning);
  else console.log(JSON.stringify(hookDecision(event, mode, loadAllowlist())));
} catch (e) {
  deny(`Ion's computer-use check failed, so the step isn't allowed: ${(e as Error).message}`);
}
