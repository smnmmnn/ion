// Asks macOS for every permission workers need (Automation, Screen Recording, Accessibility), up front. Run by `./ion permissions`
// as a one-off launchd job, so the grants go to the same node that runs ion-core's workers.
import { report, runProbes } from "../src/permissions.js";

console.log(report(await runProbes()));
