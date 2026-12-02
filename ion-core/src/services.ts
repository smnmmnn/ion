import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { log } from "./log.js";
import { sh } from "./util.js";

/** What each known service is for, in words the voice model can match against requests. */
const DESCRIPTIONS: Record<string, string> = {
  gmail: "email",
  "google calendar": "calendar and meetings",
  "google drive": "documents and files in Drive",
  "wispr flow": "recorded meetings, transcripts and meeting notes",
  notion: "notes and docs in Notion",
  clay: "people and company data",
  crustdata: "people and company data",
  attio: "CRM contacts and deals",
  "claude docs": "Claude documents",
  tldraw: "whiteboard",
  figma: "designs",
  slack: "Slack messages, channels and DMs",
  linear: "issues",
  github: "code and pull requests",
};

export interface Service {
  name: string;
  about?: string;
  connected: boolean;
}

/**
 * The last list seen, kept on disk. ion-core restarts after every merged improvement, and the
 * first `claude mcp list` takes seconds; a conversation that started in that gap (2 Dec, f29)
 * got no list at all, so Ion told the user four times that Slack wasn't connected when it was.
 */
const cacheFile = () => join(config.home, "services.json");

function loadCached(): Service[] {
  try {
    return existsSync(cacheFile()) ? (JSON.parse(readFileSync(cacheFile(), "utf8")) as Service[]) : [];
  } catch {
    return [];
  }
}

let services: Service[] = loadCached();

/**
 * Reads the connectors and MCP servers Claude Code has (`claude mcp list`), so Ion can say
 * accurately what it can reach. Takes a few seconds; refreshed every 30 minutes.
 */
export async function refreshServices() {
  try {
    const { stdout } = await sh("claude", ["mcp", "list"], { timeout: 30_000 });
    const found = parseServices(stdout);
    if (found.length) {
      services = found;
      writeFileSync(cacheFile(), JSON.stringify(found));
    }
    log("services.refreshed", { connected: services.filter((s) => s.connected).map((s) => s.name), needsSignIn: services.filter((s) => !s.connected).map((s) => s.name) });
  } catch (err) {
    log("services.error", { error: err instanceof Error ? err.message.split("\n")[0] : String(err) });
  }
}

/** Parses `claude mcp list` output into services, first entry per name wins. */
export function parseServices(stdout: string): Service[] {
  const found: Service[] = [];
  for (const line of stdout.split("\n")) {
    const m = line.match(/^(?:claude\.ai\s+|plugin:[^:]+:)?([^:]+):\s+\S+.*-\s+(✔|!|✗)\s*(.*)$/);
    if (!m) continue;
    const name = m[1].trim();
    if (found.some((s) => s.name.toLowerCase() === name.toLowerCase())) continue;
    found.push({ name, about: DESCRIPTIONS[name.toLowerCase()], connected: m[2] === "✔" });
  }
  return found;
}

/** Names of the user's services, for speech recognition hints. */
export function serviceNames(): string[] {
  return services.map((s) => s.name);
}

/** For tests: set the known services directly. */
export function setServicesForTest(list: Service[]) {
  services = list;
}

export function startServiceRefresh() {
  void refreshServices();
  setInterval(() => void refreshServices(), 30 * 60_000).unref();
}

/** One sentence the voice model and lookups can use. */
export function describeServices(): string {
  if (!services.length)
    return "The list of connected services hasn't loaded yet. Don't tell the user a service is missing or not connected: try it with lookup or a task, and if it isn't connected the result will say so.";
  const fmt = (s: Service) => (s.about ? `${s.name} (${s.about})` : s.name);
  const on = services.filter((s) => s.connected).map(fmt);
  const off = services.filter((s) => !s.connected).map((s) => s.name);
  return [
    on.length ? `Connected services, readable with lookup and usable in tasks: ${on.join(", ")}.` : "",
    off.length ? `Set up but not signed in (the user can sign in at claude.ai under connectors): ${off.join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
