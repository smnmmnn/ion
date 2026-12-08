import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { principalOf } from "./peer-api.js";
import type { PeerEvent } from "./peers.js";

export type PeerHook = { id: string; url: string; secret: string };

const expand = (path: string) => (path.startsWith("~") ? join(homedir(), path.slice(1)) : path);
const WAKE = new Set(["item.answered", "thread.told", "thread.ready"]);

export function loadPeerHooks(home = expand(process.env.ION_HOME ?? "~/.ion")): PeerHook[] {
  const file = expand(process.env.ION_PEER_CONFIG ?? join(home, "peers.json"));
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, { handle?: string; instance?: string; webhookUrl?: string; webhookSecret?: string }>;
  const hooks: PeerHook[] = [];
  for (const entry of Object.values(raw)) {
    if (!entry?.handle || !entry.webhookUrl || !entry.webhookSecret) continue;
    try {
      hooks.push({ id: principalOf(entry.instance ? `${entry.handle}/${entry.instance}` : entry.handle).id, url: entry.webhookUrl, secret: entry.webhookSecret });
    } catch {
      continue;
    }
  }
  return hooks;
}

export function signWake(secret: string, raw: string) {
  return `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
}

async function deliver(hook: PeerHook, raw: string, attempt = 0): Promise<void> {
  try {
    const res = await fetch(hook.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ion-Signature": signWake(hook.secret, raw) },
      body: raw,
      signal: AbortSignal.timeout(2_000),
    });
    if (res.status >= 500 && attempt === 0) await deliver(hook, raw, 1);
  } catch {
    if (attempt === 0) await deliver(hook, raw, 1);
  }
}

export function wakePeers(hooks: PeerHook[], event: PeerEvent) {
  if (!hooks.length || !WAKE.has(event.type)) return;
  const raw = JSON.stringify({
    cursor: event.cursor,
    type: event.type,
    thread: event.thread,
    threadName: event.threadName,
    ...(event.by && { by: event.by }),
    ...(event.item && { item: event.item }),
    text: event.text,
    at: event.at,
  });
  for (const hook of hooks) void deliver(hook, raw);
}
