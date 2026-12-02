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
  /** A read-only script that makes macOS ask. */
  script: string;
  /** Script language for osascript; AppleScript unless set. */
  language?: "JavaScript";
  /** The System Settings > Privacy & Security pane where a denial is fixed. */
  pane: string;
}

/** The apps the mac-apps skill uses. Each probe only reads; none sends, changes or deletes anything. */
export const AUTOMATION_APPS = ["Notes", "Calendar", "Reminders", "Mail", "Messages", "Music", "Finder", "System Events"];

export function probes(apps: string[] = AUTOMATION_APPS): Probe[] {
  return apps.map((app) => ({
    what: `control ${app}`,
    script: app === "System Events" ? `tell application "System Events" to count processes` : `tell application "${app}" to count windows`,
    pane: "Automation",
  }));
}

/**
 * Screen Recording and Accessibility, needed when a task reads or clicks through an app's
 * window. Asked at setup with the rest, so a task that has to look at the screen doesn't
 * stall on a question nobody is there to answer. Both only check; neither captures or clicks.
 */
export const SCREEN_PROBES: Probe[] = [
  {
    what: "record the screen (to read app windows)",
    language: "JavaScript",
    // Shows the macOS question the first time; false until it is allowed.
    // JXA's CoreGraphics bridge doesn't include this function, so it's bound by hand.
    script: `ObjC.bindFunction("CGRequestScreenCaptureAccess", ["bool", []]); if (!$.CGRequestScreenCaptureAccess()) throw new Error("not authorized")`,
    pane: "Screen Recording",
  },
  {
    what: "use accessibility (to click through app windows)",
    // UI scripting makes macOS ask for Accessibility; it only reads the front app's name.
    script: `tell application "System Events" to get name of first process whose frontmost is true`,
    pane: "Accessibility",
  },
];

/** Everything `./ion permissions` asks for: app control, then the screen. */
export function allProbes(): Probe[] {
  return [...probes(), ...SCREEN_PROBES];
}

export type ProbeResult = { what: string; pane: string; ok: true } | { what: string; pane: string; ok: false; error: string };

export type RunScript = (script: string, language?: "JavaScript") => Promise<void>;

const osascript: RunScript = (script, language) =>
  new Promise((resolve, reject) => {
    // Long timeout: macOS waits for the user to click Allow.
    execFile("osascript", [...(language ? ["-l", language] : []), "-e", script], { timeout: 120_000 }, (err, _out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(),
    );
  });

/** One at a time, so the user sees one macOS question at a time. */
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
