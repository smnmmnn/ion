// Asks macOS for every Automation permission workers need, up front. Run by `./ion permissions`
// as a one-off launchd job, so the grants go to the same node that runs ion-core's workers.
import { report, runProbes } from "../src/permissions.js";

console.log(report(await runProbes()));
