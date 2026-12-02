import { execFile } from "node:child_process";

export interface Probe {
  what: string;
  script: string;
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

export function allProbes(): Probe[] {
  return [...probes(), ...SCREEN_PROBES];
}

export type ProbeResult = { what: string; pane: string; ok: true } | { what: string; pane: string; ok: false; error: string };

export type RunScript = (script: string, language?: "JavaScript") => Promise<void>;

const osascript: RunScript = (script, language) =>
  new Promise((resolve, reject) => {
    execFile("osascript", [...(language ? ["-l", language] : []), "-e", script], { timeout: 120_000 }, (err, _out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(),
    );
  });

export async function runProbes(list: Probe[] = allProbes(), run: RunScript = osascript): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const p of list) {
    try {
      await run(p.script, p.language);
      results.push({ what: p.what, pane: p.pane, ok: true });
    } catch (e) {
      results.push({ what: p.what, pane: p.pane, ok: false, error: (e as Error).message });
    }
  }
  return results;
}

export function report(results: ProbeResult[]): string {
  return results
    .map((r) =>
      r.ok
        ? `ok       ${r.what}`
        : /not allowed|-1743|-1719|not authori[sz]ed|assistive access/i.test(r.error)
          ? `DENIED   ${r.what}: allow it in System Settings > Privacy & Security > ${r.pane}`
          : `skipped  ${r.what}: ${r.error}`,
    )
    .join("\n");
}
