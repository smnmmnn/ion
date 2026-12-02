# macOS permission questions are asked at setup, and only checked at run time

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
macOS asks for Automation ("node wants to control Notes"), Screen Recording and Accessibility the first time a process needs them. Workers run under ion-core, so without care the question pops up in the middle of a task, often while the user is away, and the task fails. The grant belongs to the process that asks, so it has to be asked from ion-core's own launchd job.

## Decision
- `./ion permissions` (and the first `./ion`) asks for everything up front. The ear asks for its own permissions (microphone, speech recognition, motion) when it is opened with `--ask-permissions`.
- The worker probes run as a one-off launchd job (`dev.ion.permissions`) with the same `node` and PATH as ion-core, not from the terminal. `./ion` waits for that job, prints its output, removes the job and marks setup done in `~/.ion/permissions-asked`.
- The probes are harmless and run once, while the user is at the screen: one Automation probe per app the mac-apps skill uses, then Screen Recording and Accessibility. Each probe only reads (counts windows or processes, reads the front app's name); none sends, changes or deletes anything. The app list must follow the mac-apps skill.
- The probes run one at a time, so the user sees one macOS question at a time, with a long (two-minute) timeout, because macOS waits for the user to click Allow.
- Screen Recording is asked with `CGRequestScreenCaptureAccess`, which shows the question the first time and returns false until allowed. Accessibility is asked by a UI-scripting read through System Events.
- At run time, `checkEnvironment` only checks (`CGPreflightScreenCaptureAccess`, `AXIsProcessTrusted`) and never makes macOS show a question. It runs osascript under ion-core's node, the process that needs the grant. It lists every problem, not just the first, so the user can fix them in one go.
- JXA's CoreGraphics bridge doesn't include the screen-capture functions, so they are bound by hand with `ObjC.bindFunction`.
- macOS 14 (Darwin 23) is the oldest the Claude apps support for computer use, so older systems are reported as too old.

## Consequences
- Swapping the preflight calls for request calls would make status checks pop up questions.
- A probe that writes anything would act on the user's apps during setup.
- Running probes in parallel would stack several macOS questions at once; a short timeout would fail a probe while the user is still reading the question.
- Running the probes from another process (a terminal) would look like it works, but grant that process, not ion-core. If ion-core's `node` changes, the permissions have to be asked again.

## Where
- `ion`: `permissions`
- `ion-core/scripts/permissions.ts`
- `ion-core/src/permissions.ts`: `probes`, `AUTOMATION_APPS`, `SCREEN_PROBES`, `allProbes`, `runProbes`, `osascript`
- `ion-core/src/computer-use.ts`: `macDeps`, `EnvDeps`, `MIN_DARWIN`, `checkEnvironment`
