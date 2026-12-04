# Proposal: Ion on the iPhone (handoff from the Mac)

Status: parked on 2 Dec 2026 after discovery. On 3 Dec a web-page prototype was built (shape 1, "Mac at home, awake"): see [Ion on your phone](phone.md). Written 2 Dec 2026 from the code as it is today. It sorts Ion's features into easy, hard and impossible to continue on an iPhone, so the next step can be picked. It refines Phase 2 in [Status](status.md).

## TL;DR

- **The ear moves, the brain stays.** ion-ear (audio, wake, gestures) is a thin client. ion-core (tools, tasks, workers, attention) does all the work and has to stay on a Mac. The iPhone app is a second ear for the same ion-core.
- **Everything hangs on one question: is a Mac awake and reachable while you're out?** If yes, almost every feature carries over with no change to ion-core. If the only Mac is a laptop asleep in your bag, nothing works, because even the voice token comes from ion-core.
- **Two pieces of plumbing come first:** ion-core only listens on `127.0.0.1`, and it only keeps one ear, which the Mac ear takes back within 2 seconds of losing it.
- **The hard part is iOS itself:** keeping the app alive in your pocket so Ion can speak up, and listening for "hey Ion" without killing the battery.
- **Impossible:** workers running on the iPhone, Ion acting inside other iPhone apps, Ion seeing the iPhone's screen, and Ion in a phone call.
- **The cloud can loosen the Mac dependency, not remove it.** Claude Managed Agents can run tasks that don't need the Mac, and those keep going while the Mac sleeps. Ion stays reachable with the Mac asleep only if ion-core itself moves to an always-on host. Mac-only work (your Chrome, Mac apps, Shortcuts) still waits for the Mac. See [Cloud sandboxes and Managed Agents](#cloud-sandboxes-and-managed-agents).

## How the parts split today

| Part | Where it runs | Mac-bound because | On the iPhone |
|---|---|---|---|
| Voice session (OpenAI Realtime) | ion-ear, straight to OpenAI with a 10-minute token from `GET /realtime/session` | Nothing: `URLSessionWebSocket` + `AVAudioEngine` | Ports as is |
| Tools, tasks, decisions, attention | ion-core | Spawns Claude Code, AppleScript, Terminal | Stays on the Mac |
| Ear ↔ core link | WebSocket `/ear` with the bearer token in `~/.ion/token` | Binds `127.0.0.1` (`server.ts`) | Needs a private network path |
| Headset detection, takeover | ion-ear `HeadsetMonitor` (CoreAudio HAL) | macOS-only API | Rewrite with `AVAudioSession` route changes |
| Wake phrase | ion-ear, SpeechAnalyzer on device | Nothing (SpeechAnalyzer is on iOS 26) | Ports, but see battery below |
| Nod / shake | ion-ear, `CMHeadphoneMotionManager` | Nothing | Ports as is |
| Stem press | ion-ear, play/pause key or the mute gesture | `MPRemoteCommandCenter` + mute handler | Both exist on iOS; same music clash |
| Talk shortcut ⌃Space | ion-ear, Carbon hotkey | macOS-only | Action button / Lock Screen control |
| Notch | ion-ear, AppKit overlay | macOS-only | Dynamic Island (Live Activity) |
| Task window | ion-ear, SwiftUI over `GET /tasks/overview` | AppKit window | SwiftUI list, same endpoint |

## Easy: carries over once the iPhone ear exists and reaches ion-core

These need no change in ion-core, because they already run there.

- **Talking to Ion.** Same Realtime session, same instructions, same voice.
- **Quick lookups** (Gmail, Slack, notes, web, Apple Notes), `current_time`, `spending`.
- **Tasks:** start, list, check, message, cancel, merge by voice. Workers keep running on the Mac with your Claude Code setup.
- **Decisions:** spoken questions and answers, including nod and shake (AirPods head tracking works the same on iOS).
- **Updates and "what's new?":** the attention queue lives in ion-core, so anything pending on the Mac is still pending on the phone.
- **Tasks that use the Mac** (your Chrome, Mac apps, Notes, connectors) keep working as long as the Mac is awake. Not yet checked: Chrome and AppleScript with the Mac's screen locked.
- **Settings and the improvement loop:** autonomy, voice, feedback, improve mode.
- **Task list on screen:** a SwiftUI port of the task window, from the same endpoint.
- **Starting a conversation without the wake phrase:** Action button, a Lock Screen control, or "Hey Siri, Ion" through an App Intent.
- **Picking up mid-conversation.** Each Realtime session starts fresh today; it gets recent tasks but not the last few things said. ion-core already logs every `said.user` / `said.assistant`, so adding the last few turns to the next session's instructions (`realtime.ts`) makes the phone carry on from where the Mac stopped. Small change, helps the Mac too.
- **Time zone when travelling.** `current_time` uses the Mac's zone. The iPhone ear can send its own in `hello`.

## Hard: possible, but real work or a trade-off

1. **Reaching ion-core from outside.** It binds `127.0.0.1` on purpose: anyone who reaches it can start Claude Code tasks. Use a private network (Tailscale or similar) and bind to that interface only, keeping the bearer token. Never open it to the internet. Moderate work, high stakes.
2. **One ear at a time, and the Mac takes it back.** ion-core keeps a single `ear`; a new connection replaces the old one. That is almost a handoff already, but the Mac ear reconnects every 2 s (`CoreLink.swift`) and would kick the phone off in a loop. Needed: ears say who they are in `hello`, and ion-core picks the active one (the one with the AirPods, or the one you spoke to last). The idle ear stays connected but quiet.
3. **Who has the AirPods.** Apple's automatic switching moves AirPods between Mac and iPhone by itself, and the Mac ear with `takeOverDefaults` grabs them back as the Mac's input and output. Both ears need to back off when the other is active. This is also the natural trigger for handoff: AirPods move to the phone, the Mac ear sees the headset go, the phone ear takes over.
4. **Keeping the Mac awake.** A MacBook sleeps when the lid closes. "Out and about" needs a Mac left at home on power and kept awake (Phase 1 already plans lid-closed running), or ion-core on an always-on Mac (a Mac mini). A laptop that comes with you in a bag can't serve.
5. **Ion speaking up while the phone is in your pocket.** iOS suspends a background app within seconds, which drops the WebSocket, so ion-core's "now" notices (finished tasks, decisions) can't reach you. Options:
   - Keep an audio session running in the background (allowed with the audio background mode): reliable while the mic is open, costs battery and shows the orange dot.
   - Push notifications from ion-core through APNs: wakes the app or shows a notice. Needs the paid Apple developer program and an APNs key, which is Ion's first credential of its own (today it has only connectors and the OpenAI key).
   - A Live Activity for "task running / decision waiting", updated by push.
6. **"Hey Ion" with the phone locked.** SpeechAnalyzer runs on iOS, but listening all the time means a mic always open in the background: battery drain, the orange dot, AirPods stuck in call mode, and iOS may still end it. The Mac's "press" mode (stem, Action button, Siri) is the realistic default on the phone, with wake mode as an opt-in.
7. **"My controls" from the phone.** Today it opens the task's session in Terminal on the Mac, which you can't see while away. The likely route is Claude Code's Remote Control, which lets the Claude iPhone app steer a session running on the Mac. ion-core spots your on-screen session by looking for `claude --resume` in the process list, so that check would need to change. Needs a closer look.
8. **Actions that mean "this device".** `open_on_mac` and `run_shortcut` run on the Mac, so "call Anna" rings on an empty desk. They should run on whichever device is active. On the iPhone that means opening a URL or a Shortcut in the foreground, which needs the phone unlocked and a tap for calls.

## Impossible (or ruled out by design)

- **Workers on the iPhone.** iOS can't run Node or spawn Claude Code. Without a reachable Mac (or a server), Ion can talk but can't do anything.
- **Ion acting inside other iPhone apps.** No AppleScript, no Accessibility API, no clicking. Only what apps expose through App Intents and Shortcuts, and those mostly need you to tap.
- **"Look at my screen" on the iPhone.** An app can't see other apps' screens. The only way is a screen broadcast you start yourself each time.
- **Computer use on the Mac while you're away.** Allowed only in a session open in front of you ([Computer use](computer-use.md)). From the street nobody is watching that screen, so it stays refused unless that rule changes, which it shouldn't.
- **Ion in a phone call.** No audio API for phone or FaceTime calls, as in [the calls proposal](calls-integration.md). Ion also can't hear "hey Ion" while a call holds the mic.
- **A true "Hey Siri" replacement.** A third-party app can't hold a low-power, always-on wake word with the phone locked the way Siri does. Point 6 above is the closest it gets.

## Cloud sandboxes and Managed Agents

Facts as of Dec 2026, from Anthropic's Managed Agents docs. Managed Agents is in beta.

### What Managed Agents is

You store an agent (model, system prompt, tools, MCP servers, skills) once. Each run is a session. For each session Anthropic runs the agent loop and a container where its bash, file and code tools run. You send messages in and read events out (a stream, or a webhook when a session changes state). A session finishes a piece of work and goes idle, waiting for the next message. It keeps its history and container until you delete it. Two environment types:
- **cloud:** Anthropic runs the container. Networking can be limited to listed hosts. GitHub repositories can be mounted.
- **self_hosted:** the loop stays with Anthropic, but the tools run on a machine you control. A worker on that machine polls Anthropic's work queue, so nothing has to reach in from outside.

Other useful parts: **vaults** for MCP and API credentials (refreshed by Anthropic, kept out of the sandbox), **memory stores** that last across sessions, **scheduled deployments** (cron), **session budgets** (a hard dollar cap per session), and **permission policies** per tool.

Cost: API token prices, plus $0.08 per hour that a session is running, plus $10 per 1,000 web searches. That is billed to an API account, separate from the Claude Code login Ion's workers use today.

### How it maps onto Ion

ion-core already keeps tasks behind one seam (`Workers` in `workers.ts`: dispatch, follow up, cancel, answer). A second backend behind that seam could run tasks as Managed Agents sessions:

| Ion today (Agent SDK on the Mac) | Managed Agents |
|---|---|
| `dispatch_task` starts a local Claude Code session | create a session with the instructions as its first message |
| `message_task`, landing a branch by voice | send a `user.message`; it queues while the session works |
| `cancel_task` | `user.interrupt` |
| Spoken decisions: `canUseTool` → `policy.ts` decides allow / ask / deny | Set every tool to `always_ask`. The session pauses with `requires_action`, ion-core runs the same `classify`, then lets it run or asks you, and answers with `user.tool_confirmation`. Ion's autonomy levels carry over unchanged. |
| A task finishes → the attention queue | the session goes idle with `end_turn` → the same queue, by stream or webhook |
| "My controls" opens Terminal | `ant beta:sessions connect` attaches a terminal; the Console's session viewer is a web page you could open on the phone |
| CLAUDE.md, Ion's skills | the system prompt, skills from a GitHub repo's `.claude/skills`, memory stores |
| Your Claude connectors | each MCP server declared on the agent, with its own vault credential |

### What can run in the cloud

- **Fits well:** research, writing and drafts, web lookups, anything through a remote MCP server (Slack, Notion, Wispr Flow and the like), and code work on repositories on GitHub. With the GitHub MCP server, landing a branch by voice works too.
- **Can't:** anything that needs your Mac. That means your Chrome signed in as you (the LinkedIn skill), Mac apps and Notes through AppleScript, Shortcuts, local files not in git, computer use, and outside Claude Code sessions.
- **Needs checking:** whether every connector Ion uses today has a remote MCP server the API can reach. Some claude.ai connectors (Gmail, Google Calendar) may exist only inside claude.ai.

### What it changes and costs

- **Tasks outlive the Mac's sleep.** A cloud session keeps working with the lid closed. When ion-core wakes, it catches up from the session's event list and reports the result.
- **But Ion itself still sleeps with the Mac.** ion-core is a long-running server (WebSockets to the ears, the OpenAI key, the task list). It can't run inside a Managed Agents session, which has no way in from outside. For "talk to Ion with the Mac asleep", ion-core has to move to an always-on host: a small server or a Mac mini.
- **A self-hosted environment on the Mac** puts all tasks behind one API: cloud tasks run at once, and Mac-only tasks run when the Mac's worker is polling. Whether Mac work waits in the queue while the Mac sleeps needs checking. It still wouldn't give those tasks your Chrome extension, only bash (and through it AppleScript).
- **It breaks the rule "connectors only, no tokens of its own".** Ion would hold an Anthropic API key and vault credentials, and session history stays with Anthropic until deleted.
- **Approvals get slower.** With `always_ask` on every tool, each step waits for a round trip to ion-core. Leaving read-only tools on `always_allow`, or using the server's `auto` policy for them, reduces that. `auto` is not a human check, so risky tools stay on `always_ask`.

### Claude Code cloud sessions (the other sandbox)

Claude Code on the web runs the same Claude Code harness in a cloud sandbox on a GitHub repository, and the Claude iPhone app can watch and steer it. That is closer to Ion's workers today: same tools, same CLAUDE.md, on the Claude login. It also fits "my controls" from the phone. Not yet checked: whether ion-core can start such a session and read its progress through a supported interface. If not, Managed Agents is the programmable option.

### Three shapes, from least to most work

1. **Mac at home, awake.** No cloud. Everything in this page works as described above.
2. **Cloud overflow.** ion-core stays on the Mac. Tasks that don't need the Mac go to Managed Agents (or Claude Code cloud sessions) and keep going while the Mac sleeps. Talking to Ion still needs the Mac awake.
3. **Cloud core.** ion-core on an always-on host. Tasks run on Managed Agents, plus the Mac as a self-hosted environment when it's awake. Both ears connect to that host. Ion is reachable with every Mac asleep, and only Mac-only tasks wait. It is the biggest change. ion-core keeps a lot on local disk: the task list, logs, feedback, the improvement loop that edits Ion's own repo, and reloads. It would face the internet, so it needs strong authentication.

### First slice: one critical-path workflow in the cloud

Cloud core is the long-term goal: people don't care which machine Ion runs on, unless the work needs data or apps on their Mac. Before rewriting ion-core, prove the path with one workflow.

**Which workflow.** Of Ion's 127 tasks so far, about half are code on a GitHub repository ("add a heads-up principle", "fix stem press", "commit and push principles"). About a quarter need the Mac (LinkedIn, Messages, Notes, screens), and the rest are research and small jobs. So the slice is:

> "Hey Ion, in the ion repo, add X and push it to a branch." Ion asks "Push the X branch to GitHub?", you nod, and a little later you hear "The X change is pushed to branch ion/t130."

That one sentence crosses every new piece: voice → ion-core → a cloud session with the repo mounted → a risky step that pauses → a spoken decision → a nod → the session carries on → a result spoken back. It needs no claude.ai connectors, only a GitHub token, and the outcome (a branch on GitHub) is easy to check. A research task ("research X and tell me what you find") makes a cheaper smoke test, but it rarely asks anything, so it doesn't test decisions.

**Step A: cloud workers, ion-core still on the Mac.** The voice side stays as it is.
- `ION_WORKER_BACKEND=managed` (off by default) sends tasks for projects with a GitHub remote to Managed Agents. Everything else stays local.
- A new `src/managed.ts`, used from `Workers.run`, does the session work:
  - creates the session with the repo as a `github_repository` resource and the instructions as the first message;
  - reads the event stream;
  - takes the last agent message as the result, through the same `SPOKEN SUMMARY` line;
  - follow-ups go as `user.message`, cancel as `user.interrupt`.
- Decisions reuse what exists. The agent's `bash`, `write` and `edit` tools are `always_ask`, and `read`, `glob` and `grep` are `always_allow`. On a pause, ion-core maps the tool name (`bash` → `Bash`), runs `classify` with the repo's mount path as the working directory, and then either allows it at once or asks through `Workers.ask`. It answers with `user.tool_confirmation`.
- A one-time setup creates the agent and the environment. Keep them as files synced with `ant apply`, or as a small script, and store their ids in `.env`. This needs an Anthropic API key and a fine-grained GitHub token for the repo: Ion's first credentials of its own.
- Tests use a fake client, as the worker tests already pass a fake `query`.
- **Done when:** the sentence above works end to end from the AirPods, and a task started before closing the lid is reported after you open it again.

**Step B: move ion-core off the Mac.**
- Run the same ion-core on an always-on host. Reach it over a private network first (Tailscale), not the public internet.
- With `ION_HOST=cloud`, hide the tools that need a Mac (`open_on_mac`, shortcuts, Notes, "my controls", outside sessions, Chrome), so Ion says what it can't do instead of failing.
- Point the Mac ear at the host: `coreURL` in `~/.ion/ear.json` and the token in `~/.ion/token` already make the ear's core address configurable.
- **Done when:** the same workflow works with ion-core remote.

**Step C: the iPhone ear,** as in [Suggested order](#suggested-order). It now needs no Mac at all for this workflow.

**Projects: what the Mac gives for free.** On the Mac a task runs in any folder under `ION_PROJECTS_ROOT`, exactly as it is on disk. In the cloud, a session sees only what is pushed to GitHub.
- **Switching projects isn't the problem.** Each task is already its own session, and each session mounts the repos it needs. One session can mount several, and repos are cached, so later sessions start faster.
- **What's on disk is the problem.** On 2 Dec, 86 folders were in `~/Dev`:

  | Folder state | Count |
  |---|---|
  | On GitHub, nothing local | 11 |
  | On GitHub, with local changes the cloud wouldn't see | 19 |
  | git, but no remote | 20 |
  | Not git at all | 36 |

  The Ion repo itself had uncommitted work that day.
- **Some projects need macOS to build.** ion-ear needs Swift on macOS 26, and a cloud container is Linux.
- **Ion's own tasks so far:** 43 in the ion project, 83 with no project, and 1 elsewhere.

So the cloud doesn't replace the Mac for code. ion-core picks a place for each task:
- **The Mac when it's awake:** every folder, local changes, macOS toolchains.
- **Otherwise the cloud,** if the project is on GitHub with nothing unpushed and builds on Linux.
- **Otherwise the task waits for the Mac,** and Ion says why ("the design compiler isn't on GitHub, so that waits for your Mac").

To keep "in the derivd project" working with the Mac asleep, ion-core keeps a project list: each folder's name, its GitHub remote, and whether it had local changes, refreshed while the Mac is awake. Pushing work in progress automatically, so that the cloud can see it, would push as you, so it stays a spoken decision.

**Left out of the slice:** quick lookups in the cloud (they'd move to the Messages API with MCP connectors), connectors through vaults, the improvement loop (it uses local worktrees and reloads ion-core), "my controls", and Mac-only tasks through a self-hosted environment.

**What to measure:** time from "push it" to the spoken question, time to start a session (container plus clone), cost per task next to the local workers (about $0.30–2 so far), and whether the event stream recovers after a dropped connection.

## Suggested order

1. **Decide where ion-core lives while you're out:** a Mac left at home awake, an always-on Mac mini, or a cloud host (shape 3 above). Everything else depends on it.
2. **ion-core plumbing, testable from the Mac alone:** private-network binding, several ears with one active, last turns added to new sessions, time zone from the ear.
3. **Minimal iPhone ear, used with the app open:** port `RealtimeClient`, `Audio` (with `AVAudioSession`), `CoreLink`, head gestures, the Action button. Handoff by switching the AirPods.
4. **Pocket mode** (the phone page can't do this: it ends the call when the phone locks and offers a Talk Shortcut instead, see [Talking with the phone locked](phone.md#talking-with-the-phone-locked); plan in [Talking with the iPhone locked](design/locked-talk.md)): background audio session first; push and a Live Activity if that's not enough.
5. **Device-aware actions and "my controls" over Remote Control.**
