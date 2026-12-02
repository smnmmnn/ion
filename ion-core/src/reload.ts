/**
 * Safe auto-restart for development (`npm run dev`). The watcher in scripts/dev.ts
 * feeds file changes in here; this decides when the server may actually restart:
 *
 * 1. Changes are debounced, so a worker's burst of edits causes one restart.
 * 2. The new code must typecheck first. A broken edit leaves the old server running.
 * 3. While a task is running, a decision is waiting or a conversation is open, the
 *    restart waits, so nothing in flight is killed. It goes ahead once Ion is idle.
 *
 * No git, no network: restarting is the only thing this ever does.
 */
import path from "node:path";

export interface ReloadOptions {
  /** Quiet time after the last change before acting. */
  debounceMs: number;
  /** How often to check again while Ion is busy. */
  busyPollMs: number;
  /** Run the typecheck before restarting. */
  typecheck: boolean;
}

export const DEFAULT_RELOAD: ReloadOptions = { debounceMs: 1500, busyPollMs: 5000, typecheck: true };

export function reloadOptions(env: NodeJS.ProcessEnv = process.env): ReloadOptions {
  const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    debounceMs: num(env.ION_RELOAD_DEBOUNCE_MS, DEFAULT_RELOAD.debounceMs),
    busyPollMs: Math.max(500, num(env.ION_RELOAD_BUSY_POLL_MS, DEFAULT_RELOAD.busyPollMs)),
    typecheck: env.ION_RELOAD_TYPECHECK !== "0",
  };
}

/** Which changed files (relative to ion-core) should restart the server. */
export function shouldReload(file: string): boolean {
  const f = file.split(path.sep).join("/");
  if (f === ".env" || f === "package.json") return true;
  if (!f.startsWith("src/")) return false;
  const base = f.split("/").pop() ?? "";
  if (base.startsWith(".") || base.endsWith("~") || /\.(tmp|swp)$/.test(base)) return false;
  return /\.(ts|json)$/.test(base);
}

export interface Activity {
  runningTasks: number;
  pendingDecisions: number;
  conversation: boolean;
  /** Updates queued to be spoken (not digest). They live in memory: a restart would lose them. */
  queuedUpdates?: number;
}

/** Why a restart has to wait, or undefined when Ion is idle. */
export function busyReason(a: Activity | undefined): string | undefined {
  if (!a) return undefined; // server down or not answering: nothing to protect
  const parts: string[] = [];
  if (a.runningTasks) parts.push(`${a.runningTasks} task${a.runningTasks > 1 ? "s" : ""} running`);
  if (a.pendingDecisions) parts.push(`${a.pendingDecisions} decision${a.pendingDecisions > 1 ? "s" : ""} waiting`);
  if (a.conversation) parts.push("a conversation is open");
  // 2 Dec: a restart right after two tasks finished dropped both results before they were spoken.
  if (a.queuedUpdates) parts.push(`${a.queuedUpdates} update${a.queuedUpdates > 1 ? "s" : ""} not yet spoken`);
  return parts.length ? parts.join(", ") : undefined;
}

export interface ReloadDeps {
  /** Current activity, or undefined if the server can't be reached. */
  activity: () => Promise<Activity | undefined>;
  /** Typecheck; resolves to error output, or undefined when it passes. */
  check: () => Promise<string | undefined>;
  restart: (files: string[]) => Promise<void>;
  report: (event: string, data?: Record<string, unknown>) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export class Reloader {
  private pending = new Set<string>();
  private timer: unknown;
  private busyWith?: string;
  private running = false;
  private forced = false;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (t: unknown) => void;

  constructor(
    private deps: ReloadDeps,
    private opts: ReloadOptions = DEFAULT_RELOAD,
  ) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  /** A file changed (path relative to ion-core). Ignored unless it can affect the server. */
  changed(file: string) {
    if (!shouldReload(file)) return;
    this.pending.add(file.split(path.sep).join("/"));
    this.schedule(this.opts.debounceMs);
  }

  /** Restart now, skipping the busy wait (typing "rs" in the dev terminal). The typecheck still applies. */
  force() {
    this.pending.add("(manual)");
    this.schedule(0, true);
  }

  private schedule(ms: number, forced = false) {
    if (forced) this.forced = true;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      void this.tick();
    }, ms);
  }

  /** Exposed for tests: run one decision step now. */
  async tick() {
    if (this.running || !this.pending.size) return;
    this.running = true;
    try {
      if (!this.forced) {
        const busy = busyReason(await this.deps.activity());
        if (busy) {
          if (busy !== this.busyWith) this.deps.report("reload.waiting", { reason: busy, files: [...this.pending] });
          this.busyWith = busy;
          this.schedule(this.opts.busyPollMs);
          return;
        }
      }
      this.busyWith = undefined;
      if (this.opts.typecheck) {
        const errors = await this.deps.check();
        if (errors) {
          // Keep the old server. The next edit tries again.
          this.deps.report("reload.blocked", { reason: "typecheck failed, old server kept running", files: [...this.pending], errors: errors.slice(0, 2000) });
          this.pending.clear();
          this.forced = false;
          return;
        }
      }
      const files = [...this.pending];
      this.pending.clear();
      this.forced = false;
      this.deps.report("reload.restarting", { files });
      await this.deps.restart(files);
    } finally {
      this.running = false;
      // Changes that arrived while checking or restarting get their own round.
      if (this.pending.size && this.timer === undefined) this.schedule(this.opts.debounceMs);
    }
  }
}
