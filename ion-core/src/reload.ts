import path from "node:path";

export interface ReloadOptions {
  debounceMs: number;
  busyPollMs: number;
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
  queuedUpdates?: number;
}

export function busyReason(a: Activity | undefined): string | undefined {
  if (!a) return undefined;
  const parts: string[] = [];
  if (a.runningTasks) parts.push(`${a.runningTasks} task${a.runningTasks > 1 ? "s" : ""} running`);
  if (a.pendingDecisions) parts.push(`${a.pendingDecisions} decision${a.pendingDecisions > 1 ? "s" : ""} waiting`);
  if (a.conversation) parts.push("a conversation is open");
  if (a.queuedUpdates) parts.push(`${a.queuedUpdates} update${a.queuedUpdates > 1 ? "s" : ""} not yet spoken`);
  return parts.length ? parts.join(", ") : undefined;
}

export interface ReloadDeps {
  activity: () => Promise<Activity | undefined>;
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

  changed(file: string) {
    if (!shouldReload(file)) return;
    this.pending.add(file.split(path.sep).join("/"));
    this.schedule(this.opts.debounceMs);
  }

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
      if (this.pending.size && this.timer === undefined) this.schedule(this.opts.debounceMs);
    }
  }
}
