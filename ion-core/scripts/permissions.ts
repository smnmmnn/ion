import { checkEnvironment, currentMode, envReportText, loadAllowlist } from "../src/computer-use.js";
import { report, runProbes } from "../src/permissions.js";

console.log(report(await runProbes()));
const mode = currentMode();
console.log(envReportText(await checkEnvironment({ mode, session: "on-screen", allowlist: loadAllowlist() }), mode));
