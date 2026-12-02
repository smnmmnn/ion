import { execFile } from "node:child_process";

/**
 * macOS asks for Automation access ("node wants to control Notes") the first time a process
 * scripts an app. Workers run under ion-core, so without this the question pops up in the
 * middle of a task, often while the user is away, and the task fails. `./ion permissions`
 * runs these harmless reads once, from ion-core's own launchd job, so every question is asked
 * at setup while the user is at the screen.
 */
export interface Probe {
  /** What the user is granting, in plain words. */
  what: string;
  /** A read-only AppleScript that makes macOS ask. */
  script: string;
}

/** The apps the mac-apps skill uses. Each probe only reads; none sends, changes or deletes anything. */
export const AUTOMATION_APPS = ["Notes", "Calendar", "Reminders", "Mail", "Messages", "Music", "Finder", "System Events"];

export function probes(apps: string[] = AUTOMATION_APPS): Probe[] {
  return apps.map((app) => ({
    what: `control ${app}`,
    script: app === "System Events" ? `tell application "System Events" to count processes` : `tell application "${app}" to count windows`,
  }));
}

export type ProbeResult = { what: string; ok: true } | { what: string; ok: false; error: string };

export type RunScript = (script: string) => Promise<void>;

const osascript: RunScript = (script) =>
  new Promise((resolve, reject) => {
    // Long timeout: macOS waits for the user to click Allow.
    execFile("osascript", ["-e", script], { timeout: 120_000 }, (err, _out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(),
    );
  });

/** One at a time, so the user sees one macOS question at a time. */
export async function runProbes(list: Probe[] = probes(), run: RunScript = osascript): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const p of list) {
    try {
      await run(p.script);
      results.push({ what: p.what, ok: true });
    } catch (e) {
      results.push({ what: p.what, ok: false, error: (e as Error).message });
    }
  }
  return results;
}

export function report(results: ProbeResult[]): string {
  return results
    .map((r) =>
      r.ok
        ? `ok       ${r.what}`
        : /not allowed|-1743|not authori[sz]ed/i.test(r.error)
          ? `DENIED   ${r.what}: allow it in System Settings > Privacy & Security > Automation`
          : `skipped  ${r.what}: ${r.error}`,
    )
    .join("\n");
}
