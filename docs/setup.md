# Setup

## What you need

Ion doesn't start without these:

- A Mac with macOS 26 or later. Ion is Mac-only: the ear is a Swift menu-bar app.
- Xcode or the Swift 6.2 toolchain, to build the ear.
- Node 22 or later.
- Claude Code, installed, signed in and on your PATH. Your plan needs the models Ion uses (lookups default to `claude-haiku-5-5`; see [Configuration](configuration.md)).
- An OpenAI API key, for the voice and transcription.
- This repo as a git clone. The improvement loop builds on `main`; if your main branch has another name, set `ION_BASE_BRANCH`.

These are optional. Without them, Ion still runs but does less:

| Without | What you lose |
|---|---|
| AirPods | The wake phrase while the window is closed, and nodding yes or shaking no. Use ⌃Space and the Mac's own mic. Other headphones: set `headsetMatch` in `ear.json` ([The ear](ear.md)); nods only work on headphones macOS reports head motion for |
| The Claude in Chrome extension | Tasks that browse websites as you. Set `ION_WORKER_CHROME=0` so tasks don't try |
| Connectors at claude.ai | Lookups and tasks in Gmail, Slack, your calendar and the like. Ion reads the list with `claude mcp list` |
| Terminal.app | "My controls" opens tasks there. For iTerm or another terminal, set `ION_TERMINAL` |
| Apple's apps (Notes, Shortcuts, Mail…) | Reading notes, running shortcuts, the `mac-apps` skill |
| `jq` | The `ion-review` skill |
| English | Wake phrases, the voice's instructions and its spoken updates are in English. Set `wakeLocale` and `wakePhrases` in `ear.json` for another language; Ion still answers in the language you speak |

Up to eight of your connectors are passed to speech recognition as hints, so their names are heard right more often. The voice model also knows your project folders.

## 1. Check Claude Code

Ion's workers use your normal Claude Code setup: its login, settings, MCP servers and CLAUDE.md files. Check it works on its own first:

```bash
claude -p "say ok"
```

## 2. Start Ion

```bash
cp ion-core/.env.example ion-core/.env    # then set OPENAI_API_KEY in it
ion-ear/scripts/make-signing-cert.sh      # once, so macOS keeps Ion's permissions across rebuilds (see below)
./ion
```

`./ion` installs ion-core's dependencies, checks that it typechecks, builds the ear into `ion-ear/build/Ion.app`, then starts both. A waveform icon appears in the menu bar. Run it again after any change, yours or a worker's: it rebuilds and restarts both. If a task is running, a decision is waiting or a conversation is open, it stops and tells you. `--now` restarts anyway.

Ion is a menu-bar app, so it has no Dock icon most of the time. Its app icon (a white "I" on black, like the phone page on the home screen) shows in Finder, Spotlight and System Settings, and in the Dock and Cmd-Tab while the Tasks window is open. The icon is `ion-ear/Resources/AppIcon.icns`, drawn in code by `ion-ear/scripts/make-icon.swift`; change that script and run `swift scripts/make-icon.swift` in `ion-ear` to redraw it. `bundle.sh` copies it into the app.

ion-core runs in the background as a launchd agent (`dev.ion.core`). It starts when you log in, comes back if it crashes, and still reloads itself after code changes, never mid-task or mid-sentence (see [Development](development.md#auto-restart)). If you started one by hand in a terminal, `./ion` stops it first.

The agent uses the PATH of the shell you ran `./ion` from, so tasks find the same `node`, `git` and `claude` you do. If you install a tool or change your PATH later, run `./ion` again.

```bash
./ion restart core     # or ear: just one part
./ion status           # up? ear connected? anything running?
./ion logs             # follow ~/.ion/core.out and ~/.ion/ear.log
./ion permissions      # ask for every macOS permission again
./ion stop             # stop both; ion-core won't start at login until the next ./ion
```

To run ion-core in a terminal instead, `./ion stop`, then `npm start` or `npm run dev` in `ion-core`.

## 3. Permissions

The first `./ion` asks for every macOS permission Ion needs, one after another, while you're at the screen, so a task doesn't fail later on a question nobody saw. Click Allow on each:

- **The ear:** microphone, speech recognition (for the wake phrase) and motion (for nod and shake). Motion is only asked when AirPods are connected.
- **Tasks:** whether Ion may control Notes, Calendar, Reminders, Mail, Messages, Music, Finder and System Events. These open the apps and only read; nothing is sent or changed. The grant goes to `node`, the same program that runs tasks.
- **Reading the screen:** Screen Recording and Accessibility, so a task can read an app's window and, as a last resort, click through it. Nothing is captured or clicked while asking. If macOS opens System Settings instead of asking, switch `node` on there. Screen Recording starts working after the next `./ion` restart.
- **Private files:** Full Disk Access, so a task can read your Messages history and other app data macOS keeps private. macOS never asks for this one, so `./ion permissions` checks it and, if it's missing, opens System Settings at Full Disk Access: switch `node` on there (add it with + if it isn't listed). It takes effect after the next `./ion` restart.

`./ion` asks from a short background job that runs the same `node` as ion-core, because macOS gives the permission to whichever program asked: asking from the terminal would allow the terminal, not Ion. If the `node` that runs ion-core changes, run `./ion permissions` again.

It prints what was allowed and what was denied, with where to fix it. Run `./ion permissions` any time to go through it again, for example after saying no by mistake. One thing it can't ask for: site access for the Claude extension in Chrome (set in the extension).

Without this step, macOS asks for motion access the first time Ion waits for a nod, and for each app the first time a task uses it.

macOS ties these permissions to the app's signature. Run `ion-ear/scripts/make-signing-cert.sh` once before the first build: it adds a self-signed "Ion Local Signing" certificate to your login keychain, and `bundle.sh` signs with it, so the permissions survive rebuilds. Without it the app is signed ad hoc, and macOS forgets the permissions, Accessibility included, after each rebuild. `ION_SIGN_IDENTITY` picks another signing identity.

## 4. Talk

Put your AirPods in and say "hey Ion, what can you do?" Without AirPods, press ⌃Space.

Settings are in [Configuration](configuration.md).
