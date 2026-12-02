// Asks macOS for every permission workers need (Automation, Screen Recording, Accessibility), up front. Run by `./ion permissions`
// as a one-off launchd job, so the grants go to the same node that runs ion-core's workers.
import { checkEnvironment, currentMode, envReportText, loadAllowlist } from "../src/computer-use.js";
import { report, runProbes } from "../src/permissions.js";

console.log(report(await runProbes()));
// Computer use: what an on-screen session ("my controls") would be missing. Checks only, never asks.
const mode = currentMode();
console.log(envReportText(await checkEnvironment({ mode, session: "on-screen", allowlist: loadAllowlist() }), mode));
