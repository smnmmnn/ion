/**
 * Who has the controls of a task, like two pilots: Ion (in the background, by voice) or the user
 * (on screen). Exactly one of them at a time, so only one process ever writes to the session.
 *
 * "My controls" stops Ion's worker and opens the real session in a terminal window (ION_TERMINAL), where unfinished work
 * carries on straight away, so the user watches it and steers. "Your controls", or
 * closing that session on screen, gives the task back to Ion, which reads what the user did and
 * carries on if there's work left.
 */
import type { Attention } from "./attention.js";
import { config } from "./config.js";
import { currentMode, onScreenSettings } from "./computer-use.js";
import { log } from "./log.js";
import { notice } from "./phrasing.js";
import { isClaudeSession, parsePs, type Proc } from "./sessions.js";
import type { Task, TaskStore } from "./store.js";
import { sh } from "./util.js";
import type { TakeResult, Workers } from "./workers.js";

/** How often to look for the user's screen sessions. */
const POLL_MS = 5_000;
/** A task handed to the user whose session never shows up on screen in this long goes back to Ion. */
const OPEN_GRACE_MS = 60_000;
/** How long to wait for a screen session to close before forcing it. */
const CLOSE_WAIT_MS = 5_000;

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const appleString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * How to open a new window running `command` in the user's terminal app. "Terminal" and "iTerm" are
 * driven by AppleScript; anything else is a shell command template with {command} in it.
 */
export function terminalLaunch(terminal: string, command: string): { file: string; args: string[] } {
  const app = terminal.trim();
  if (/^terminal(\.app)?$/i.test(app))
    return { file: "osascript", args: ["-e", `tell application "Terminal" to do script ${appleString(command)}`, "-e", 'tell application "Terminal" to activate'] };
  if (/^iterm2?(\.app)?$/i.test(app))
    return {
      file: "osascript",
      args: [
        "-e", 'tell application "iTerm"',
        "-e", "create window with default profile",
        "-e", `tell current session of current window to write text ${appleString(command)}`,
        "-e", "activate",
        "-e", "end tell",
      ],
    };
  if (!app.includes("{command}")) throw new Error(`ION_TERMINAL must be Terminal, iTerm, or a command containing {command}; it is "${app}".`);
  return { file: "/bin/sh", args: ["-c", app.replaceAll("{command}", shellQuote(command))] };
}

/** What the screen session is told when the user takes over work that isn't finished, so it keeps going. */
export const CARRY_ON = "Carry on with the task where you left off. I've taken over on screen and I'm watching; I may interrupt to steer.";

/**
 * The shell command that opens a task's own session (never a copy), optionally with a first message.
 * It carries Ion's computer-use rules for on-screen sessions (src/computer-use.ts): denied when off;
 * look and navigate allowed and writes refused in look mode (the default); every write asked in
 * control mode; plus the hook that checks the allowlist.
 */
export function screenCommand(t: Pick<Task, "cwd" | "sessionId">, prompt?: string, mode = currentMode()): string | undefined {
  if (!t.sessionId || !/^[\w-]+$/.test(t.sessionId)) return undefined;
  const rules = shellQuote(JSON.stringify(onScreenSettings(mode)));
  return `cd ${shellQuote(t.cwd)} && claude --settings ${rules} --resume ${t.sessionId}${prompt ? ` ${shellQuote(prompt)}` : ""}`;
}

/** Claude Code processes, other than Ion's own workers, that resumed one of these sessions: session id → pids. */
export function screenSessions(procs: Proc[], sessionIds: string[], self = process.pid): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (const p of procs) {
    if (p.ppid === self || !isClaudeSession(p.args)) continue;
    for (const id of sessionIds) {
      if (new RegExp(`(?:--resume|-r)[ =]${id}(?:\\s|$)`).test(p.args)) found.set(id, [...(found.get(id) ?? []), p.pid]);
    }
  }
  return found;
}

export interface ScreenDeps {
  /** Screen sessions for these session ids. */
  find(sessionIds: string[]): Promise<Map<string, number[]>>;
  /** Run a shell command in a new terminal window and bring it to the front. */
  open(command: string): Promise<void>;
  /** Close a screen session (SIGTERM, or SIGKILL when forced). */
  close(pid: number, force: boolean): void;
  alive(pid: number): boolean;
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realScreen: ScreenDeps = {
  async find(ids) {
    const { stdout } = await sh("ps", ["-axww", "-o", "pid=,ppid=,etime=,args="], { timeout: 10_000, maxBuffer: 10 << 20 });
    return screenSessions(parsePs(stdout), ids);
  },
  async open(command) {
    const { file, args } = terminalLaunch(config.terminal, command);
    await sh(file, args, { timeout: 10_000 });
  },
  close(pid, force) {
    try {
      process.kill(pid, force ? "SIGKILL" : "SIGTERM");
    } catch {
      // already gone
    }
  },
  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  now: Date.now,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export interface GiveResult {
  task: Task;
  /** It was already open on screen, so no second window was opened. */
  alreadyOnScreen: boolean;
  /** The work wasn't finished, so it carries on in the screen session. */
  keepsGoing: boolean;
}

export interface TakeBack extends TakeResult {
  /** Ion closed the session that was still open on the user's screen. */
  closedOnScreen: boolean;
}

export class Controls {
  /** Tasks whose session has been seen open on screen since they were handed over. */
  private seen = new Set<string>();
  private ticking = false;

  constructor(
    private store: TaskStore,
    private workers: Workers,
    private attention: Attention,
    private screen: ScreenDeps = realScreen,
  ) {}

  /** Start noticing when the user closes a session they had the controls of. */
  watch() {
    setInterval(() => void this.tick(), POLL_MS).unref();
  }

  /** "My controls": stop Ion's work on the task and open its real session on screen. */
  async give(ref: string): Promise<GiveResult> {
    const task = this.workers.find(ref);
    if (!screenCommand(task)) throw new Error("That task hasn't started its session yet. Try again in a moment.");
    if (task.status === "with_you" && (await this.openOnScreen(task)).length) return { task, alreadyOnScreen: true, keepsGoing: false };
    const given = await this.workers.giveControls(task.id);
    this.seen.delete(task.id);
    const keepsGoing = !!given.unfinished;
    try {
      await this.screen.open(screenCommand(given, keepsGoing ? CARRY_ON : undefined)!);
    } catch (err) {
      // Nobody has it on screen: hand it straight back so the work isn't left stopped.
      this.workers.takeControls(task.id);
      throw new Error(`Could not open ${config.terminal.includes("{command}") ? "the terminal" : config.terminal}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
    return { task: given, alreadyOnScreen: false, keepsGoing };
  }

  /** "Your controls": close the session on screen if it's still open, and give the task back to Ion. */
  async take(ref: string, message?: string): Promise<TakeBack> {
    const task = this.workers.find(ref);
    if (task.status !== "with_you") {
      if (message?.trim()) this.workers.followUp(task.id, message);
      return { task, carryingOn: !!message?.trim() || task.status === "running" || task.status === "waiting_decision", changed: false, closedOnScreen: false };
    }
    const pids = await this.openOnScreen(task);
    await this.closeAll(pids);
    this.seen.delete(task.id);
    return { ...this.workers.takeControls(task.id, message), closedOnScreen: pids.length > 0 };
  }

  /** The one task the user has the controls of, if there's exactly one. */
  onlyWithUser(): Task | undefined {
    const mine = this.store.list().filter((t) => t.status === "with_you");
    return mine.length === 1 ? mine[0] : undefined;
  }

  /** Gives back to Ion any task whose screen session has closed (or never opened). */
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const mine = this.store.list().filter((t) => t.status === "with_you" && t.sessionId);
      if (!mine.length) return;
      const open = await this.screen.find(mine.map((t) => t.sessionId!));
      for (const t of mine) {
        if (open.get(t.sessionId!)?.length) {
          this.seen.add(t.id);
          continue;
        }
        const since = Date.parse(t.withYouSince ?? "") || 0;
        if (!this.seen.has(t.id) && this.screen.now() - since < OPEN_GRACE_MS) continue;
        this.seen.delete(t.id);
        // Look again: "your controls" may have given it back while ps was running.
        if (this.store.get(t.id)?.status !== "with_you") continue;
        const back = this.workers.takeControls(t.id);
        log("controls.closed_on_screen", { id: t.id, carryingOn: back.carryingOn });
        if (back.changed && back.carryingOn) this.attention.push(notice("controlsBack", { title: t.title }, t.id), "soon");
      }
    } catch (err) {
      log("controls.watch_failed", { error: String(err) });
    } finally {
      this.ticking = false;
    }
  }

  private async openOnScreen(task: Task): Promise<number[]> {
    if (!task.sessionId) return [];
    return (await this.screen.find([task.sessionId])).get(task.sessionId) ?? [];
  }

  /** Close screen sessions and wait until they're gone, so Ion never writes to the session alongside them. */
  private async closeAll(pids: number[]) {
    if (!pids.length) return;
    for (const pid of pids) this.screen.close(pid, false);
    const deadline = this.screen.now() + CLOSE_WAIT_MS;
    while (pids.some((p) => this.screen.alive(p)) && this.screen.now() < deadline) await this.screen.sleep(200);
    for (const pid of pids.filter((p) => this.screen.alive(p))) this.screen.close(pid, true);
    log("controls.closed_screen_session", { pids });
  }
}
