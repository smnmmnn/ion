# Setup

You need a Mac with macOS 26 or later, AirPods (or the Mac's own mic and speakers), an OpenAI API key, and Claude Code signed in.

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

ion-core runs in the background as a launchd agent (`dev.ion.core`). It starts when you log in, comes back if it crashes, and still reloads itself after code changes, never mid-task or mid-sentence (see [Development](development.md#auto-restart)). If you started one by hand in a terminal, `./ion` stops it first.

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

- **The ear:** microphone, speech recognition, motion (for nod and shake) and Accessibility (so dictation can paste). Motion is only asked when AirPods are connected.
- **Tasks:** whether Ion may control Notes, Calendar, Reminders, Mail, Messages, Music, Finder and System Events. These open the apps and only read; nothing is sent or changed. The grant goes to `node`, the same program that runs tasks.

It prints what was allowed and what was denied, with where to fix it. Run `./ion permissions` any time to go through it again, for example after saying no by mistake. Two things it can't ask for: site access for the Claude extension in Chrome (set in the extension), and Accessibility for `node`, only needed if tasks should click through app windows (add it in System Settings, Privacy & Security, Accessibility).

Without this step, macOS asks for motion access the first time Ion waits for a nod, for Accessibility the first time you dictate, and for each app the first time a task uses it.

macOS ties these permissions to the app's signature. Run `ion-ear/scripts/make-signing-cert.sh` once before the first build: it adds a self-signed "Ion Local Signing" certificate to your login keychain, and `bundle.sh` signs with it, so the permissions survive rebuilds. Without it the app is signed ad hoc, and macOS forgets the permissions, Accessibility included, after each rebuild. `ION_SIGN_IDENTITY` picks another signing identity.

## 4. Talk

Put your AirPods in and say "hey Ion, what can you do?" Without AirPods, press ⌥Space.

Settings are in [Configuration](configuration.md).
