import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Probe {
  what: string;
  script?: string;
  read?: string;
  language?: "JavaScript";
  pane: string;
}

export const AUTOMATION_APPS = ["Notes", "Calendar", "Reminders", "Mail", "Messages", "Music", "Finder", "System Events"];

export function probes(apps: string[] = AUTOMATION_APPS): Probe[] {
  return apps.map((app) => ({
    what: `control ${app}`,
    script: app === "System Events" ? `tell application "System Events" to count processes` : `tell application "${app}" to count windows`,
    pane: "Automation",
  }));
}

export const SCREEN_PROBES: Probe[] = [
  {
    what: "record the screen (to read app windows)",
    language: "JavaScript",
    script: `ObjC.bindFunction("CGRequestScreenCaptureAccess", ["bool", []]); if (!$.CGRequestScreenCaptureAccess()) throw new Error("not authorized")`,
    pane: "Screen Recording",
  },
  {
    what: "use accessibility (to click through app windows)",
    script: `tell application "System Events" to get name of first process whose frontmost is true`,
    pane: "Accessibility",
  },
];

export const FULL_DISK_PANE_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

export function fullDiskProbe(home: string = homedir()): Probe {
  return {
    what: "read Messages history and other private files (Full Disk Access, macOS can't ask for it)",
    read: join(home, "Library", "Messages", "chat.db"),
    pane: "Full Disk Access",
  };
}

export function allProbes(): Probe[] {
  return [...probes(), ...SCREEN_PROBES, fullDiskProbe()];
}

export type ProbeResult = { what: string; pane: string; ok: true } | { what: string; pane: string; ok: false; error: string };

export type RunScript = (script: string, language?: "JavaScript") => Promise<void>;
export type ReadFile = (path: string) => Promise<void>;

const readOneByte: ReadFile = async (path) => {
  const handle = await open(path, "r");
  try {
    await handle.read(Buffer.alloc(1), 0, 1, 0);
  } finally {
    await handle.close();
  }
};

const osascript: RunScript = (script, language) =>
  new Promise((resolve, reject) => {
    execFile("osascript", [...(language ? ["-l", language] : []), "-e", script], { timeout: 120_000 }, (err, _out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(),
    );
  });

export async function runProbes(list: Probe[] = allProbes(), run: RunScript = osascript, read: ReadFile = readOneByte): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const p of list) {
    try {
      if (p.read) await read(p.read);
      else await run(p.script ?? "", p.language);
      results.push({ what: p.what, pane: p.pane, ok: true });
    } catch (e) {
      results.push({ what: p.what, pane: p.pane, ok: false, error: (e as Error).message });
    }
  }
  return results;
}

const DENIED_ERROR = /not allowed|-1743|-1719|not authori[sz]ed|assistive access|EPERM|operation not permitted/i;

export function report(results: ProbeResult[]): string {
  return results
    .map((r) =>
      r.ok
        ? `ok       ${r.what}`
        : DENIED_ERROR.test(r.error)
          ? `DENIED   ${r.what}: allow node in System Settings > Privacy & Security > ${r.pane}`
          : `skipped  ${r.what}: ${r.error}`,
    )
    .join("\n");
}

export function deniedPanes(results: ProbeResult[]): string[] {
  return [...new Set(results.filter((r) => !r.ok && DENIED_ERROR.test(r.error)).map((r) => r.pane))];
}
