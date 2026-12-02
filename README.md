# Ion

**Work without a computer.** Ion is a voice-first work partner for your Mac. You talk to it through your AirPods, and it does the computer work for you: in your Mac apps, your connected services and your code. So you can leave the desk and keep working.

Why we built it: [The Shape of Work](docs/MANIFESTO.md).

## What it's like

> **You:** Hey Ion, what did Mia want in her last email?\
> **Ion:** She wants to move Thursday's review to Friday at ten.\
> **You:** Tell her Friday works, and move it in my calendar.\
> **Ion:** Replying to Mia and moving the review.\
> **Ion** *(a minute later)*: The Mia reply says "Friday at ten works, see you then." Send it? *(you nod)*\
> **Ion** *(at the next pause)*: The Mia reply is sent, and the review is on Friday at ten.

## Features

- **Talk, don't look.** Say "hey Ion", press an AirPods stem, or press ⌃Space. Ion answers in a sentence or two. Talk over it to cut it off.
- **Quick answers.** Questions about your email, calendar, notes, documents or the web get answered in the same turn, usually in about ten seconds.
- **Tasks that run on their own.** A goal becomes a task: research, drafts, code, organizing, sending. Each task is its own Claude Code session, and several run at once.
- **A yes before anything you can't take back.** Sending, publishing, pushing and deleting wait for your spoken yes. Nod for yes, shake your head for no.
- **Good timing.** Ion tells you about finished work at a natural pause, never over you. Ask "what's new?" for anything it held back.
- **Your accounts, your Mac.** Ion reaches Gmail, Slack, Notion and the like through your own Claude connectors. Tasks can use Mac apps like Notes, Calendar and Mail, and your own Chrome, signed in as you.
- **Take the controls.** Say "my controls" and a task opens on your screen in Terminal, still running. Say "your controls" and Ion takes it back.
- **It gets better as you use it.** Tell Ion what it got wrong, and when you say so, it builds the fix on a separate branch and merges it only after your yes. After each conversation it looks for its own mistakes.

## Requirements

- A Mac with macOS 26 or later
- Xcode, or the Swift 6.2 toolchain
- Node 22 or later
- [Claude Code](https://claude.com/claude-code), installed and signed in
- An OpenAI API key, for the voice

Works best with AirPods. Without them, use ⌃Space and the Mac's own mic and speakers, but you lose the wake phrase and nodding. For tasks in your email, Slack and calendar, connect those services in your Claude account. For tasks that browse websites as you, install the Claude in Chrome extension.

## Getting started

```bash
git clone https://github.com/smnmmnn/ion.git
cd ion
claude -p "say ok"                        # check that Claude Code works
cp ion-core/.env.example ion-core/.env    # then set OPENAI_API_KEY in it
ion-ear/scripts/make-signing-cert.sh      # once, so macOS remembers Ion's permissions
./ion                                     # build and start Ion
```

`./ion` builds both parts and starts them. A waveform icon appears in the menu bar. The first run asks for each macOS permission Ion needs (microphone, speech recognition, motion, and access to your Mac apps). Click Allow on each.

Then put your AirPods in and say **"hey Ion, what can you do?"**

The full steps are in [Setup](docs/setup.md).

## Using Ion

Things you can say:

| Say | What happens |
|---|---|
| "What's on my calendar tomorrow?" | A quick answer |
| "Draft a reply to Mia saying Friday works" | A task: Ion drafts it and asks before sending |
| "In the ion project, add a logout test" | A task in `~/Dev/ion` |
| "How's the logout test going?" or "What's new?" | Progress and results |
| "My controls" / "Your controls" | Take a task over on screen, or hand it back |
| "Stop asking me" / "Be careful" | Change how often Ion asks first |
| "Bye" | Close the conversation |

Commands for the app:

```bash
./ion status         # is it up, is the ear connected, is anything running
./ion logs           # follow the logs
./ion restart core   # restart one part (core or ear)
./ion permissions    # ask for the macOS permissions again
./ion stop           # stop Ion
```

Run `./ion` again after any change to the code. If a task is running or a conversation is open, it stops and tells you; `./ion --now` restarts anyway.

## How it works

Ion has two parts, both on your Mac:

- **ion-ear** is a Swift menu-bar app. It finds your AirPods, listens for the wake phrase, plays Ion's voice and notices nods. It talks to OpenAI Realtime directly.
- **ion-core** is a local TypeScript server. It runs the tools the voice calls, keeps the task list and decides when Ion speaks up. It runs each task as a Claude Code session, with your normal Claude Code login, settings and MCP servers.

Ion asks how much it may do on its own at three levels: careful, balanced (the default) and autonomous. See [How Ion works](docs/how-it-works.md) and [Safety](docs/safety.md).

## Configuration

Set ion-core's settings in `ion-core/.env`, like the voice, the model for tasks, or where your projects live (`ION_PROJECTS_ROOT`, `~/Dev` by default). Set the ear's in `~/.ion/ear.json`, like the wake phrases or the talk shortcut. Every setting is in [Configuration](docs/configuration.md) and [The ear](docs/ear.md).

## Development

```bash
cd ion-core
npm run typecheck    # check the types
npm test             # unit tests, and a check that the docs are up to date
```

The ear's Swift tests run with `ion-ear/scripts/test.sh`. More in [Development](docs/development.md).

## Docs

- **Using Ion:** [Setup](docs/setup.md) · [Voice tools](docs/voice-tools.md) · [Safety](docs/safety.md) · [Configuration](docs/configuration.md) · [The ear](docs/ear.md) · [Skills](docs/skills.md) · [Computer use](docs/computer-use.md)
- **Inside Ion:** [How Ion works](docs/how-it-works.md) · [The improvement loop](docs/feedback-loop.md) · [Self-review](docs/self-review.md) · [Evals](docs/evals.md)
- **Working on Ion:** [Development](docs/development.md) · [Status](docs/status.md) · [Open-sourcing Ion](docs/open-source.md)
- **Proposals:** [Calls](docs/calls-integration.md) · [iPhone](docs/iphone-handoff.md)

## Status

Ion is early. It runs on one Mac, with you nearby. What's tested and what's next: [Status](docs/status.md).

## License

Apache 2.0. See [LICENSE](LICENSE).

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).
