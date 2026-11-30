/**
 * `npm run dev`: runs ion-core and restarts it after code changes, safely.
 * The rules live in src/reload.ts: debounce, typecheck first, wait while Ion is busy.
 * Type "rs" and Enter to restart now (skips the busy wait, not the typecheck).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../src/config.js";
import { log } from "../src/log.js";
import { Reloader, reloadOptions, type Activity } from "../src/reload.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const opts = reloadOptions();
let child: ChildProcess | undefined;

function start() {
  child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { cwd: root, stdio: "inherit" });
  const me = child;
  me.on("exit", (code, signal) => {
    if (child !== me) return; // we stopped it on purpose
    child = undefined;
    log("reload.server_exited", { code, signal, note: "waiting for a file change to start it again" });
  });
}

function stop(): Promise<void> {
  const c = child;
  child = undefined;
  if (!c || c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => c.kill("SIGKILL"), 5000);
    c.once("exit", () => {
      clearTimeout(kill);
      resolve();
    });
    c.kill("SIGTERM");
  });
}

async function activity(): Promise<Activity | undefined> {
  if (!child) return undefined;
  try {
    const tokenFile = join(config.home, "token");
    const token = existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "";
    const res = await fetch(`http://127.0.0.1:${config.port}/status`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000) });
    return res.ok ? ((await res.json()) as Activity) : undefined;
  } catch {
    return undefined;
  }
}

function typecheck(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const tsc = spawn(join(root, "node_modules/.bin/tsc"), ["--noEmit"], { cwd: root });
    let out = "";
    tsc.stdout.on("data", (d) => (out += d));
    tsc.stderr.on("data", (d) => (out += d));
    tsc.on("error", (err) => resolve(String(err)));
    tsc.on("exit", (code) => resolve(code === 0 ? undefined : out.trim() || `tsc exited ${code}`));
  });
}

const reloader = new Reloader(
  {
    activity,
    check: typecheck,
    restart: async () => {
      await stop();
      start();
    },
    report: (event, data) => log(event, data),
  },
  opts,
);

watch(join(root, "src"), { recursive: true }, (_e, name) => name && reloader.changed(join("src", String(name))));
watch(root, (_e, name) => name && reloader.changed(String(name)));

process.stdin.on("data", (d) => {
  if (String(d).trim() === "rs") reloader.force();
});
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => void stop().then(() => process.exit(0)));
}

log("reload.watching", { dir: relative(process.cwd(), join(root, "src")) || "src", ...opts });
start();
