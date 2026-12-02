import { basename } from "node:path";
import { sh } from "./util.js";

export interface OutsideSession {
  pid: number;
  where: "terminal" | "claude app";
  folder?: string;
  project?: string;
  running_for: string;
}

export interface Proc {
  pid: number;
  ppid: number;
  etime: string;
  args: string;
}

export function parsePs(out: string): Proc[] {
  return out
    .split("\n")
    .map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), etime: m[3], args: m[4] }));
}

export function isClaudeSession(args: string): boolean {
  if (/--chrome-native-host|\/Helpers\/disclaimer|\bmcp serve\b/.test(args)) return false;
  const exe = args.split(/ (?=-)/)[0];
  return /(^|\/)claude$/.test(exe) || /\/claude\/versions\/[^/ ]+$/.test(exe);
}

export function parseCwds(out: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const l of out.split("\n")) {
    if (l.startsWith("p")) pid = Number(l.slice(1));
    else if (l.startsWith("n") && pid) cwds.set(pid, l.slice(1));
  }
  return cwds;
}

export function spokenAge(etime: string): string {
  const m = etime.match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return etime;
  const [d, h, min] = [Number(m[1] ?? 0), Number(m[2] ?? 0), Number(m[3])];
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (d) return unit(d, "day");
  if (h) return unit(h, "hour");
  return min ? unit(min, "minute") : "under a minute";
}

export function outsideSessions(procs: Proc[], cwds: Map<number, string>, self = process.pid): OutsideSession[] {
  return procs
    .filter((p) => isClaudeSession(p.args) && p.ppid !== self)
    .map((p) => {
      const folder = cwds.get(p.pid);
      return {
        pid: p.pid,
        where: /\.app\/Contents\//.test(p.args) || /--input-format stream-json/.test(p.args) ? ("claude app" as const) : ("terminal" as const),
        ...(folder ? { folder, project: basename(folder) } : {}),
        running_for: spokenAge(p.etime),
      };
    });
}

export async function findOutsideSessions(): Promise<OutsideSession[]> {
  const procs = parsePs((await sh("ps", ["-axww", "-o", "pid=,ppid=,etime=,args="], { timeout: 10_000, maxBuffer: 10 << 20 })).stdout);
  const pids = procs.filter((p) => isClaudeSession(p.args) && p.ppid !== process.pid).map((p) => p.pid);
  if (!pids.length) return [];
  let cwds = new Map<number, string>();
  try {
    cwds = parseCwds((await sh("lsof", ["-Fn", "-a", "-d", "cwd", "-p", pids.join(",")], { timeout: 10_000 })).stdout);
  } catch (err) {
    const stdout = (err as { stdout?: string }).stdout;
    if (stdout) cwds = parseCwds(stdout);
  }
  return outsideSessions(procs, cwds);
}
