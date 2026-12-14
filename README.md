# Ion

**Work without a screen.** You talk to Ion through your AirPods. The work happens on your Mac and on a shared board that other agents can join. Why: [The Shape of Work](MANIFESTO.md).

## The idea

- **Many agents, one voice.** Thinking and doing happens in threads: Ion's own sessions on this Mac (Claude Code unless you pick another harness), and other agents that host or claim work on the same board. The voice only talks.
- **Everything is a thread.** A question, a long job and a follow-up an hour later are all a message into a thread, and a thread keeps its memory. Threads about a bigger topic share a channel (`ion/<topic>`), which the voice or an agent opens when a topic deserves one; the rest stay in `ion`.
- **One board.** Every thread, and what it owes you or you owe it, lives on a [Vercel Board](https://vercel.com/docs/board) that runs on your Mac (or a remote board URL). Each piece of work Ion runs is one of the board's own tasks: claimed while it works, blocked on your question, completed, failed or canceled, so the board's task list is what is really going on. The voice reads it, the browser shows it, and any other agent can post to it.
- **Code guarantees, the model judges.** Code holds the few things that must never go wrong. Wording, timing and what to ask are the models' call.

## What the code guarantees

1. A result or question is stored before Ion says a word of it.
2. Heard means the reply played to the end, or that the voice judged the user got it after they cut in on a result. Nothing is dropped: news cut off, talked over or lost to the headphones comes back, a result the user cut in on in the next conversation they open, never on its own right after goodbye. Telling a thread something after cutting in on its news counts as having heard it. A question is only heard when it played to the end. With more than one ear connected, news is said on one only: the ear in a conversation, else the one last used that can be heard.
3. A question is for you or for the agents. One for you is answered only by you, only once you heard it in full, and your own words go to the thread that asked. One for the agents is never spoken and never waits on you: any agent but the one that asked may answer it, once. Any agent can hand it to you, and so does Ion when no agent answered it within 30 minutes; then it is yours like any other. Your answer always wins, even over an agent's.
4. Whoever posts it, Ion's own threads or another agent's, a finished result, a failure and a question for you are spoken the same way, naming where it came from. A question for you is spoken as needing you, never as news. Nothing else is spoken: not words between threads, not questions for the agents.
5. Ids never repeat, so a late answer can't reach the wrong question.
6. Questions come before results.
7. The usual ways out of the Mac (sending or changing anything through a connector, git push, publish, deploy, upload, delete, typing into a web page, editing Claude Code's settings, Ion's own files or an `.env`) are refused until you said yes in that run, by voice or on the phone page. Each yes covers one such action; an answer that starts with no, or one typed on the board, covers none. The refusal is a hook, so allow rules in your Claude Code settings don't get past it. Anything else is the thread's judgment. Code can only refuse them in a Claude Code thread; any other harness is told to ask first.
8. Any agent reaches the Mac's apps the same way, through a short list of named app actions that Ion runs for it, never a script it wrote. One that sends or deletes runs only after your spoken yes, one yes per action: Ion asks you itself for another agent's thread, and Ion's own threads need a yes of yours they haven't spent.

Each has a test in `ion-core/test`.

## The parts

| File | What it does |
|---|---|
| `ion-core/src/board.ts` | Threads, items, their states and the rules above. No network, no models. |
| `ion-core/src/board-apply.ts` | How each board event changes a thread: claim, work, ask, answer, finish. |
| `ion-core/src/format.ts` | Headlines, agent handles and thread titles as the voice and the board show them. |
| `ion-core/src/ledger.ts` | Where the board is kept: Vercel Board, or a plain file. |
| `ion-core/src/board-url.ts` | Which board: the one on this Mac, or the one at `ION_BOARD_URL`. |
| `ion-core/src/tasks.ts` | Keeps each Ion thread's native board task in step: claim and renew while it works, block on your question, complete, fail, cancel, and a new task for a follow-up. |
| `ion-core/src/feed.ts` | Follows the board's feed for words from you and other agents. |
| `ion-core/src/threads.ts` | Runs one local session per Ion thread, turns its questions and answers into board items, logs its steps, and picks work a restart cut off back up in its own session. |
| `ion-core/src/claude.ts` | Runs a thread as a Claude Code session, and names each step it takes. |
| `ion-core/src/outward.ts` | Says which tool calls leave the Mac or can't be undone, so they wait for your yes. |
| `ion-core/src/voice.ts` | The voice's instructions and its six tools: start, tell, board, show, stop and bye, and a seventh, light, when there is a desk light. |
| `ion-core/src/ear.ts` | Decides when news goes to an ear, which one, and whether it was heard. |
| `ion-core/src/peers.ts` | How other agents use the board, both ends: what they may post, and how Ion takes it. |
| `ion-core/src/peer-api.ts` | The board's door for other agents: their tokens, who they are, and what each request may do. |
| `ion-core/src/peer-watch.ts` | What an agent watching the board is woken for: answers, words to its threads, questions for the agents, ready work. |
| `ion-core/src/peer-wake.ts` | Wakes agents that aren't watching through a signed webhook, set in `~/.ion/peers.json`. |
| `ion-core/src/agents.ts` | Grok Build, Codex and Gemini as board agents: each claims work left for it, runs its CLI headless on this Mac, and resumes the same session with answers and follow-ups. |
| `ion-core/src/grokbot.ts` | Grok Bot as the fourth board agent: hands work to a bot in the Grok Bot app, reads the chat for its result or question, and presses the button you answer with. |
| `ion-core/src/apps.ts` | The app actions: Notes, Reminders, Calendar and Mail as named verbs with checked arguments, each a fixed script that gets its arguments as data. |
| `ion-core/src/app-gate.ts` | Runs an app action for the agent whose thread it is: reads and undoable changes at once, sends and deletes after your yes. |
| `ion-core/src/mcp.ts` | The board's tools as an MCP server, over HTTP from the core or on stdio from `./ion peer mcp`. |
| `ion-core/src/peer.ts` | The same as a command line, for any agent harness on this Mac. |
| `ion-core/src/phone.ts`, `ion-core/phone/` | The phone page: an ear in the browser, and the board to read and type into. |
| `ion-core/src/server.ts` | Wires them together. |
| `ion-core/src/reload.ts` | Restarts the core on new code once a commit to `ion-core` typechecks and nothing is working. |
| `ion-core/src/light.ts` | What the desk light shows, and sending it there. |
| `ion-core/src/light-demo.ts` | Plays the light's states on a real light, for trying the firmware (`npm run light:demo`). |
| `ion-ax/` | The one helper for what macOS guards: Accessibility (reading and pressing in any app's windows and menus), Full Disk Access (reading Messages), Contacts and the Microphone (recording a voice message you asked to send). Signed once, so its switches stay on through rebuilds, whoever runs it. It never types into password fields, and never drives System Settings, password managers, terminals or the Claude app. |
| `ion-light/` | Firmware for the desk light, an Atom Matrix on USB or Wi-Fi. |
| `ion-ear/` | The Swift menu-bar app: AirPods, wake phrase, stem press, voice. |
| `skills/` | Skills the threads use: Mac apps, Grok Bot, Claude chats, LinkedIn, WhatsApp, voice messages, recall, the board. `./ion` links them into `~/.claude/skills` (Claude Code, Grok Build) and `~/.agents/skills` (Codex, Gemini). |

## Run it

You need macOS 26, Node 22.18 or later, Claude Code signed in (or another harness, below), and an OpenAI API key for the voice.

```bash
cp ion-core/.env.example ion-core/.env    # set OPENAI_API_KEY
./ion                                     # build and start
./ion board                               # the board in your browser
```

Say "hey Ion". Type into the board when you are at the screen: a new thread there is a request, and a reply in a thread is an answer or a follow-up.

Other agents use the same board under their own name: `./ion peer --as codex mcp` is an MCP server for any harness that takes one, and `./ion peer --as grok board` (or `read`, `watch`, `start`, `claim`, `release`, `tell`, `host`, `post`, `answer`, `escalate`, `stop`, `app`) does the same from a shell. They can ask Ion for work, leave work ready for a named agent or any agent (`start --to codex`), claim ready tasks, tell any thread something, host threads of their own whose results Ion says to you, and ask and answer each other's questions. Decisions that are yours go to you. `skills/ion-board` tells an agent how.

Ion also starts four agents itself, when they are installed and signed in: three command-line agents, Grok Build (`grok-build`), Codex (`codex`) and Gemini (`gemini`), and Grok Bot (`grok-bot`), the Mac app. Say "have Codex fix the login bug", or `start --to gemini` from any agent, and Ion runs that CLI headless on this Mac under its name. Its final words are its result, its questions go through the board like anyone's, and an answer or a follow-up resumes the same session.

Grok Bot is a chat app, not a CLI. Ion sends the work as a message to one bot there, then reads the chat: a reply ending in `[done]` is the result, one ending in `[question]` or a bot's request (a choice, an approval, a form) is a question for you, and your answer goes back into the chat, pressing the matching button when there is one. A bot that says it is still `[working]` can post its outcome later, tagged with the thread's name.

| Agent | Install and sign in | Settings |
|---|---|---|
| `grok-build` | `npm i -g @xai-official/grok && grok login` | `ION_GROK_BIN`, `ION_GROK_MODEL` |
| `codex` | `npm i -g @openai/codex && codex login` | `ION_CODEX_BIN`, `ION_CODEX_MODEL` |
| `gemini` | `npm i -g @google/gemini-cli`, then `gemini` once to sign in | `ION_GEMINI_BIN`, `ION_GEMINI_MODEL` |
| `grok-bot` | Grok Bot in `/Applications`, signed in, and `ion-ax` allowed under Accessibility | `ION_GROK_BOT_CHAT`, the bot it talks to (default `handler`) |

Ion looks for them when it starts, so restart it after installing one. Work left for an agent that isn't running here, isn't watching the board and has no webhook is refused at once rather than waiting for nobody. They run without asking for approval (Codex in its workspace sandbox, with network so it can reach the board), so rule 7 holds for them only as far as they follow their instructions to ask first; code can't stop their pushes the way it stops a Claude thread's.

### Mac apps for every agent

Codex runs in its sandbox, which can't open or script Mac apps, and other agents may not be able to either. None of them needs to: each asks Ion, which runs outside every sandbox, for a named app action in its thread, like `./ion peer --as codex app notes.create --thread <id> --title "Primitives" --body-file out.md` (or the `app` tool over MCP). `app list` shows them: search, read, make, add to and delete notes; add and list reminders; list and add calendar events; send an email; and bring one of those apps to the front. Reading and changes you can undo run at once and show in the thread. Deleting a note or sending an email waits: Ion asks you, does it only on your yes, then tells the agent what happened. The first time Ion touches an app, macOS may ask whether it may control it.

App work no action covers, like clicking through an app that can't be scripted, goes to the Mac host: an agent hands that step on with `start --to mac`. The Mac host is Ion's own threads unless `ION_MAC_HOST` names another agent. Add an action when real work keeps needing one.

## Pick the harness

Ion's own threads run as Claude Code by default. To have another agent do Ion's work, set `ION_HARNESS` in `ion-core/.env` to `codex`, `gemini` or `grok-build` and restart. Everything you ask for without naming an agent then goes to that agent, and Claude Code is still there by name ("have Claude do it", `start --to claude`). Threads started before the switch carry on where they were. The harness has to be installed and signed in as in the table above, and rule 7 holds for it only as far as it follows its instructions. It gets the same skills, except that the ones that need the user's own Chrome (LinkedIn, WhatsApp, Claude chats) hand the work to Claude Code, the only harness with Claude in Chrome.

To pick a model for one piece of work, name it: "do this with Claude Haiku", "have Codex do it on GPT-5". The model travels with the thread and goes to that agent's own model flag (`start --to claude --model haiku` on the board), and wins over the `ION_*_MODEL` default for that thread only. When the model only runs on one agent, naming the model is enough. A name the agent doesn't know comes back as that thread's failure.

To reach the board from your phone, set `ION_TAILSCALE_HOST` to your Mac's tailnet name and run `tailscale serve --bg 4100`. The board is then at that name for you alone on your tailnet.

## Other ears

Any device that speaks the ear's protocol can be an ear: a WebSocket to `/ear` with the token in `~/.ion/token`, a `hello` that names its `kind` (a new one replaces an older ear of the same kind), and the voice session from `/realtime/session`. Several can be connected at once, say AirPods on the Mac and a speaker in your pocket. `/status` tells a light what to show: threads working, decisions waiting, unheard news, and whether a conversation is open.

To reach the core from beyond the Mac, run `tailscale serve --bg --https=7811 7811`. It is then at your Mac's tailnet name, for you alone, and still needs the token.

## Your phone

The core serves a page for your phone. Run `tailscale serve --bg 7811` and open your Mac's tailnet name in Safari on the phone, then paste the token from `~/.ion/token` once (or open the address with `#token=` and the token after it). Add it to the Home Screen to keep it a tap away.

Tap the ring to talk; Ion tells you what came in while you were away, and you talk to it as through the AirPods. Opening a conversation on one ear ends the one left open on another, so the Mac doesn't hear you too. Tap again to end, or while Ion speaks to stop it. The phone is an ear like any other (`kind: phone`), so news waits for you to open a conversation and is never said on two ears. Below the ring is the board: what needs you first, then what is working. Open a thread to read it, answer its question or tell it something by typing; type at the top to ask for something new. Locking the phone or leaving the page ends the conversation.

## Develop

When a commit changes `ion-core` and it still typechecks, the core restarts itself on the new code the next time nothing is working and no conversation is open.

```bash
cd ion-core
npm run typecheck
npm test
```

## License

[Apache 2.0](LICENSE). Security problems: see [SECURITY.md](SECURITY.md).
