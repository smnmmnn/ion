/**
 * Switch Ion's voice backend while it runs (the Gemini spike):
 *   npm run voice                 # show the current one
 *   npm run voice -- gemini       # Gemini Live from the next session
 *   npm run voice -- realtime     # back to OpenAI Realtime
 *   npm run voice -- default      # drop the override; ION_VOICE_BACKEND in .env decides
 * The ear starts a fresh session after its current reply, so the next "hey Ion" uses the new one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../src/config.js";

const token = readFileSync(join(config.home, "token"), "utf8").trim();
const backend = process.argv[2];
const res = await fetch(`http://127.0.0.1:${config.port}/voice-backend`, {
  method: backend ? "POST" : "GET",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: backend ? JSON.stringify({ backend }) : undefined,
});
const body = (await res.json()) as { backend?: string; error?: string };
if (!res.ok) {
  console.error(body.error ?? `ion-core answered ${res.status}`);
  process.exit(1);
}
console.log(`Voice backend: ${body.backend}${backend ? " (from the next session)" : ""}`);
