import { execFile } from "node:child_process";
import { checkEnvironment, currentMode, envReportText, loadAllowlist } from "../src/computer-use.js";
import { deniedPanes, FULL_DISK_PANE_URL, report, runProbes } from "../src/permissions.js";

const results = await runProbes();
console.log(report(results));
if (deniedPanes(results).includes("Full Disk Access")) execFile("open", [FULL_DISK_PANE_URL]);
const mode = currentMode();
console.log(envReportText(await checkEnvironment({ mode, session: "on-screen", allowlist: loadAllowlist() }), mode));
