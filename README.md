# Ion — Phase 0

A voice-first control layer for your AI agents. Put your AirPods in, say "hey Ion", and talk to agents working on your Mac, without looking at the screen.

```
AirPods ──► ion-ear (Swift menu-bar app)
              finds the AirPods · wake phrase / stem press · nod & shake · plays voice
              │  audio                             │ tool calls, transcripts, voice state
              ▼                                    ▼
          OpenAI Realtime  ◄── token from ───────── ion-core (TypeScript, 127.0.0.1:7811)
          (speech to speech, direct;                tools · task list · attention manager
           or GPT-Live, relayed by ion-core, when ION_VOICE_BACKEND=live)
                                                    │
                                                    ▼
                                         Claude Code workers (Agent SDK)
                                         one session per task, risky steps → spoken decision
```

- **ion-ear** handles everything to do with sound. It watches CoreAudio for a Bluetooth device named "AirPods", then makes it the default input and output. It listens for the wake phrase with on-device speech recognition, and keeps the last 2.5 s of audio so the words right after "hey Ion" aren't lost. It runs a conversation window that closes after 10 s of quiet. It streams audio to the voice model and plays the replies, and you can interrupt mid-sentence. Stem presses and head nods are handled here too. It also draws Ion's activity in the MacBook notch, owns the talk shortcut (⌥Space) and records dictations ("Dictate …"), which it pastes into the focused text field.
- **ion-core** holds the OpenAI key and starts each voice session. The voice backend is **OpenAI Realtime** by default: ion-core mints a 10-minute token and ion-ear connects to OpenAI directly, so audio never passes through ion-core. GPT-Live is experimental: set `ION_VOICE_BACKEND=live` in `ion-core/.env` and restart ion-core. GPT-Live has no short-lived client tokens, so ion-ear then connects to `ws://127.0.0.1:7811/live` with a one-time ticket and ion-core relays the socket to OpenAI. Ion's tools run on GPT-Live's Responses backend (`ION_LIVE_DELEGATE_MODEL`) through delegation, and ion-core answers the calls the same way. It runs the voice model's tools:
  - **quick answers:** `lookup` answers a question in the same turn: one read-only Claude call (Haiku by default, `ION_LOOKUP_MODEL`) using your Claude Code connectors, such as Gmail and meeting notes, plus files and the web. In testing it took 8–11 s and cost about $0.005, against 30 s and $0.51 through a task. A soft tick plays while it runs.
  - **time:** `current_time` gives the local date, time and time zone (the Mac's, or `ION_TIMEZONE`). Each conversation also starts with today's date in the instructions.
  - **memory:** `remember` saves a lasting fact (names and spellings, people, preferences, corrections) to `~/.ion/memory.md`, a plain list you can edit. Every conversation starts with it, plus a recap of recently finished tasks.
  - **tasks:** `dispatch_task`, `list_tasks`, `get_task`, `message_task`, `cancel_task`, `answer_decision`, `whats_new`, `list_projects`. Tasks can also **browse in your own Chrome** (Claude in Chrome), signed in as you, for sites without an API such as LinkedIn: reading pages, messages and notifications runs without asking; anything that acts as you there (sending, posting, connecting, liking, commenting, buying) always asks first, even in autonomous mode, and workers never sign in. `ION_WORKER_CHROME=0` turns it off.
  - **settings:** `set_autonomy` and `set_voice`, which switches the voice straight away in a fresh session
  - **the Mac:** `open_on_mac` (websites and apps), plus `list_shortcuts` and `run_shortcut` (Apple Shortcuts, which can call, message or control the home; Ion asks you first)
  - **dictation:** `dictate`, for "hey Ion, dictate …" in a conversation. It hands over to the ear's dictation (see [Dictation](#dictation)).
  - `end_conversation`, called when you say goodbye

  Unanswered decisions are repeated after a minute, up to three times. It starts a Claude Code session for each task and keeps the task list in `~/.ion/tasks.json`. It decides when to speak to you:
  - **now:** decisions and failures, as soon as nobody is talking.
  - **soon:** finished tasks, after 4 s of quiet.
  - **digest:** held until you ask "what's new?".
- **No ids out loud:** tasks, decisions and improvements are named by what they do ("the login fix"), never "t12". Notices carry ids in a trailing `[ref: task t3]` tag for tool calls only, and task tools accept words from the title. The eval rule `spoken_id` flags any id Ion says.
- **Phrasing templates** (`ion-core/src/phrasing.ts`): every notice and the phrasing examples in the voice instructions come from templates. Override any of them in `~/.ion/phrasing.json`, e.g. `{ "taskDone": "Finished {title}. {result}" }`. Edits to notices apply straight away; instruction examples apply from the next conversation.
- **Autonomy** (`set_autonomy`, saved in `~/.ion/settings.json`, or per task):
  - **careful:** asks before anything unfamiliar.
  - **balanced** (default): asks only before risky steps.
  - **autonomous:** never asks.

  Say "stop asking me" or "auto mode" to change it.
- **Permission policy** (`ion-core/src/policy.ts`): reading, edits inside the task's project and local build or test commands run without asking. These become a spoken decision first: `git push`, `rm -rf`, publishing, deploying, edits outside the project, and connector actions like send, create or delete. You answer by voice, or by nodding or shaking your head. Each decision is answered once: a repeat (a double nod, or the voice model echoing a nod) is ignored. Shell commands are split with quotes respected, so `grep 'a|b' file | tail`, loops and subshells made only of read-only commands run without asking. Writing flags such as `find -delete` or `sed -i` still ask. Run `npm test` in `ion-core` to check the policy and decision handling.
- **Connectors** (`ion-core/src/services.ts`): Ion reaches outside services such as Gmail, Notion or Slack only through Claude connectors. Ion has no connectors of its own: no bot tokens, no custom MCP servers, no scripts that call a service's API. You add a connector at claude.ai under Settings → Connectors. ion-core reads them with `claude mcp list` every 30 minutes and tells the voice model which ones are signed in. Sign-in and the scopes it grants belong to Claude's connector framework. On top of that, Ion's permission policy decides per tool call: lookups only get the read tools, and a task asks you first before a connector action that sends, posts, schedules or changes something. If you ask Ion to add one ("can you add a Slack connector?"), it tells you where to add it and doesn't start a task. The eval rule `connector_dispatched` flags a task started for this.

- **Improvement loop** (`ion-core/src/feedback.ts`, spec in `docs/feedback-loop.md`): tell Ion what to do better, a skill it should have, or what bugged you. `give_feedback` stores and ranks it, `feedback_status` lists what's open, and `act_on_feedback` builds, merges, parks, discards or re-rates an item. It (score = 2×impact + frequency + urgency − effort), preferences go straight to memory, and "build it" starts a worker on its own branch in `~/.ion/worktrees`. ion-core runs the tests on the branch itself, tells you when it's ready, and merges into `main` only after you say "merge it" and confirm. Never pushes. Protected files (`policy.ts`, `feedback.ts`, `workers.ts`) always ask first. `set_improve_mode`: `off`, `ask` (default) or `auto_small` (small, safe fixes build straight away). `npm run feedback` shows the list on screen.

- **Self-review** (`ion-core/src/retro.ts`): after each conversation, Ion reviews its own recording and proposes fixes for what went wrong, so you don't have to notice and report everything yourself. See [Self-review](#self-review).

## Run it

```bash
# 1. Core
cd ion-core
cp .env.example .env        # set OPENAI_API_KEY
npm install
npm start                   # listens on 127.0.0.1:7811, writes ~/.ion/token
# or
npm run dev                 # same, and restarts itself after code changes (see below)
```

**Auto-restart (`npm run dev`, `ion-core/scripts/dev.ts`, rules in `src/reload.ts`):** watches `ion-core/src`, `.env` and `package.json`, so Ion comes back online on its own after you or a worker edit it. It is careful about when:
- A burst of edits gives one restart, 1.5 s after the last change.
- The new code must pass `tsc --noEmit` first. If it doesn't, the old server keeps running and the errors go to the log (`reload.blocked`). The next edit tries again.
- While a task is running, a decision is waiting or a conversation is open, the restart waits (`reload.waiting`), checking `GET /status` every 5 s, and goes ahead once Ion is idle. So a worker editing Ion never kills itself mid-task, and you're never cut off mid-sentence. ion-ear reconnects on its own.
- Type `rs` and Enter in the terminal to restart now. That skips the wait but not the typecheck, and in-flight tasks are marked failed, as with any restart.
- If the server crashes, it stays down until the next file change.

It only ever restarts the process: no git, no network. Permission rules and protected files are unchanged. Settings: `ION_RELOAD_DEBOUNCE_MS` (1500), `ION_RELOAD_BUSY_POLL_MS` (5000), `ION_RELOAD_TYPECHECK=0` to skip the typecheck. `npm start` still runs without a watcher.

```bash
# 2. Ear (separate terminal)
cd ion-ear
./scripts/bundle.sh         # builds build/Ion.app (ad-hoc signed)
open build/Ion.app          # waveform icon appears in the menu bar
```

On first launch, macOS asks for microphone and speech recognition access. Motion access is asked the first time a decision arms head gestures. Then put your AirPods in and say "hey Ion, what can you do?"

Workers use your normal Claude Code setup: its login, settings, MCP servers and CLAUDE.md files. Check it works on its own first with `claude -p "say ok"`.

## Configuration

**ion-core** reads `ion-core/.env` (see `.env.example`):

| Setting | Default | Meaning |
|---|---|---|
| `OPENAI_API_KEY` | — | Needed for voice |
| `ION_VOICE_BACKEND` | `realtime` | Voice backend: `realtime` (OpenAI Realtime) or `live` (GPT-Live, experimental). Applies from the next voice session; also the default backend for `npm run bench:voice` |
| `ION_REALTIME_MODEL` | `gpt-realtime-2.1` | Realtime model |
| `ION_VOICE` | `marin` | Voice |
| `ION_PROJECTS_ROOT` | `~/Dev` | Where "in the X project" is looked up |
| `ION_DEFAULT_CWD` | `~` | Working folder for tasks without a project |
| `ION_WORKER_MODEL` | your Claude Code default | Model for workers |
| `ION_WORKER_CHROME` | on | `0` stops tasks from using your Chrome |
| `ION_LOOKUP_MODEL` | `claude-haiku-5-5` | Model for quick lookups |
| `ION_LOOKUP_TIMEOUT_MS` | `25000` | When a lookup gives up |
| `ION_TRANSCRIBE_MODEL` | `gpt-transcribe` | Speech-to-text model for dictation |
| `ION_DICTATE_MODEL` | `gpt-4.1-mini` | Model that tidies dictated text; `off` uses simple rules only |
| `ION_DICTATE_TIMEOUT_MS` | `6000` | How long the tidy-up may take before the rule-cleaned text is typed instead |
| `ION_LULL_MS` | `4000` | Quiet time before a "soon" update is spoken |
| `ION_TIMEZONE` | the Mac's | Time zone for `current_time` |
| `ION_IMPROVE_BUDGET_USD` | `3` | Spending cap per improvement build |
| `ION_RETRO` | on | `0` stops Ion from reviewing its own conversations (see [Self-review](#self-review)) |
| `ION_RETRO_MAX_PER_DAY` | `3` | Most new items the self-review adds to the improvement list per day |
| `ION_RETRO_SLOW_MS` | `2500` | Typical reply time above which the self-review flags slow replies |
| `ION_PORT` | `7811` | Port ion-core listens on (localhost only) |
| `ION_HOME` | `~/.ion` | Where tasks, memory, settings and logs live |
| `ION_REPO` | this repo | Repo the improvement loop builds and merges in |
| `ION_EVAL_CASES` | `~/.ion/eval-cases` | Where eval cases (conversation transcripts) are kept, outside the repo |
| `ION_LIVE_MODEL`, `ION_LIVE_DELEGATE_MODEL` | `gpt-live-1.1`, `gpt-6-luna` | GPT-Live voice model, and the Responses model it delegates Ion's tools to (when `ION_VOICE_BACKEND=live`) |
| `ION_LIVE_URL` | `wss://api.openai.com/v1/live/sessions` | GPT-Live endpoint ion-core relays to |
| `ION_RELOAD_DEBOUNCE_MS`, `ION_RELOAD_BUSY_POLL_MS`, `ION_RELOAD_TYPECHECK` | see auto-restart | `npm run dev` only |

**ion-ear** reads `~/.ion/ear.json`. All keys are optional:

```json
{
  "listenMode": "wake",
  "wakePhrases": "hey ion,hi ion,okay ion,hey ian,hey eon",
  "windowSeconds": 10,
  "headsetMatch": "AirPods",
  "takeOverDefaults": true,
  "wakePhrasesAtPause": "hey i,hi i,hey eye",
  "wakeLocale": "en-US",
  "wakeEngine": "auto",
  "coreURL": "http://127.0.0.1:7811",
  "recordAudio": false,
  "logWakeTranscripts": false,
  "liveIdleSeconds": 60,
  "notch": true,
  "hotkey": "option+space",
  "dictateWords": "dictate",
  "dictateSilenceSeconds": 2.5
}
```

- `wakePhrasesAtPause`: phrases the recognizer often stops at ("Hey I" for "Hey Ion"). They wake Ion if you pause after them. With the older recognizer they also wake it when they start an utterance; SpeechAnalyzer hears "Ion" well enough that it skips that rule, which used to wake on "Hey, I think…".
- `wakeLocale`: language of the on-device wake-phrase recognizer.
- `wakeEngine`: `auto` (default) uses Apple's SpeechAnalyzer on macOS 26 and later, biased toward "Ion" with contextual strings and a small custom language model (built once into `~/.ion/wake-model`; the speech model downloads on first use). Until it is ready, and on older macOS, it uses SFSpeechRecognizer. `legacy` always uses SFSpeechRecognizer; `analyzer` asks for SpeechAnalyzer. On 24 synthetic clips (three macOS voices) SpeechAnalyzer woke on 11 of 12 wake phrases, started 3 of 3 dictations and ignored all 9 near misses. `.build/debug/IonEar --wake-test <folder>` replays your own `.wav` clips through the detector (name them `neg_*` for clips that shouldn't wake Ion, `dictate_*` for dictations).
- `coreURL`: where ion-core runs.
- `liveIdleSeconds`: GPT-Live bills for every second a session is open, so ion-ear ends it this long after the conversation window closes; the next window starts a fresh session (about a second to connect, and the earlier conversation is no longer in the model's context). Realtime sessions stay open while the AirPods are in.
- `logWakeTranscripts`: writes the last few words the wake recognizer hears to `~/.ion/ear.log`, for tuning. Off by default because it logs what people near you say.

`"listenMode": "press"` keeps the mic closed until you press the stem. The AirPods then stay in their high-quality, low-drain mode until you start talking. With `"wake"` the mic is always open, so the AirPods are effectively on a call the whole time they're in.

**Stem press:** opens or closes the conversation window, and stops Ion if it is talking.

**Talk shortcut (`hotkey`, default ⌥Space):** does the same as a stem press, from any app. It also works without AirPods: Ion then uses the Mac's own mic and speakers, takes turns instead of letting you talk over it (press the shortcut to cut it off), and closes the mic when the conversation ends. Write it like `"ctrl+shift+i"` or `"cmd+f5"`; `"off"` disables it. It's a Carbon hot key, so it needs no Accessibility permission, but it fails (see `ear.log`) if another app already owns that combination. Wispr Flow's Fn key is untouched.

### Dictation

Say **"Dictate"** and then what you want typed, like Wispr Flow but by voice: "Dictate. Hi Mia, um, thanks for the deck, I'll be there at three, no wait, four." When you stop talking, Ion types "Hi Mia, thanks for the deck. I'll be there at four." into the text field you're in.

- **Starting:** "Dictate" as the first word after a pause starts it straight away, without opening a conversation. It needs the wake recognizer, so it works in `"wake"` mode. In a conversation (or in `"press"` mode), "hey Ion, dictate …" works too: Ion calls `dictate`, the conversation closes and dictation takes over. Either way, the words you said right after "dictate" are kept. The menu bar's **Dictate** item starts one by hand. A bottle sound means go ahead.
- **Ending:** `dictateSilenceSeconds` (default 2.5 s) of quiet after you've spoken, or a stem press, the talk shortcut or a click on the notch. It stops at 4 minutes. If you say nothing, it gives up after a few seconds. While you dictate, the notch shows the ribbon in silver and your words as you say them, from the on-device recognizer.
- **Cleanup:** ion-core sends the audio to OpenAI speech-to-text (`ION_TRANSCRIBE_MODEL`), then a small model (`ION_DICTATE_MODEL`) removes filler words, stutters and the "dictate" itself. It also applies your self-corrections ("no wait…", "scratch that"), fixes punctuation, turns "new line" and "new paragraph" into line breaks and spells names as in `~/.ion/memory.md`. It never answers or rewrites what you said. If its answer is much longer, drops half the text or takes too long, a rule-based cleanup is used instead. In testing it took 1.3–2.2 s from the end of speech to the text. gpt-4o-transcribe was faster but sometimes dropped whole sentences.
- **Typing it in:** the text goes on the clipboard and Ion presses ⌘V, then puts your clipboard back (marked transient, so clipboard managers skip it). Pasting needs **Accessibility** permission for Ion (System Settings → Privacy & Security → Accessibility); macOS asks on the first dictation. Until it's granted, the text stays on the clipboard for you to paste. The menu has **Copy last dictation**.
- **Privacy:** the logs record how long each dictation was and how many characters were typed, not the text. If ion-core can't be reached, the audio is kept in `~/.ion/dictation-failed.wav`.
- `dictateWords`: the words that start a dictation, comma-separated. `""` turns spoken "dictate" off; Ion's `dictate` tool still works.

**Notch (`notch`, default on):** while a conversation is open, the notch grows straight down, at its own width, and a silk ribbon of fine lines moves in that strip (after ElevenLabs' motion identity). Silver means you: the ribbon swells with your voice. Blue means Ion: a slow, folding twist while it works (waiting for the reply or running a tool), then the ribbon follows its voice. With nobody talking it rests in a gentle swell. When idle it's hidden and the notch looks normal. Hover over the notch to see the state, the last thing said and the shortcut. Click it to talk. On Macs without a notch it's a pill at the top of the screen. It sits above all windows, on every Space and over full-screen apps, and only takes the mouse while you hover over it. `.build/debug/IonEar --notch-demo` (after `swift build`) runs the overlay alone, cycling through the states with made-up audio levels, for working on the design.

`"recordAudio": true` also saves each conversation's audio, your side and Ion's, as WAV files next to its session log. It's off by default because it records the people around you too.

**Logs:**
- `~/.ion/sessions/<id>.jsonl`: one file per conversation. It starts with the model, voice, autonomy level and the exact instructions used (plus a `promptVersion` hash), followed by everything in order. That includes the timing: `ear.turn_latency` (from when you stop speaking to Ion's first sound), `ear.notice_latency`, `ear.tool_roundtrip`, `ear.interrupted`, opening and closing of the conversation window, and how long each update waited before it was spoken.
- `~/.ion/core.log.jsonl`: everything, across all conversations.
- `~/.ion/ear.log`: the ear's own log.
- `GET /tasks` (with the token) returns the task list as JSON.
- `GET /status` (with the token) returns `{ runningTasks, pendingDecisions, conversation }`. `npm run dev` uses it to decide when a restart is safe.

## Development

```bash
cd ion-core
npm run typecheck           # tsc --noEmit
npm test                    # unit tests, including that this README is up to date
```

**Keeping this README current:**
- `ion-core/test/readme.test.ts` fails when a voice tool, a setting, an npm script or an ion-ear setting isn't mentioned here. It runs with `npm test`, locally and on GitHub (`.github/workflows/ci.yml` runs the typecheck and tests on every push and pull request).
- `.github/workflows/readme.yml` asks Claude to review the README after pushes to `main` that change code, and opens a pull request if something user-facing changed (new capabilities, setup, behaviour). It needs a `CLAUDE_CODE_OAUTH_TOKEN` repository secret (create it with `claude setup-token`) and the Claude GitHub app; without the secret it skips. It never pushes to `main` itself.

## Evals

Past conversations become test cases that are replayed against the current instructions:

```bash
cd ion-core
npm run eval:extract -- ~/.ion/sessions/<id>.jsonl --name some-name     # or core.log.jsonl with --from/--to
npm run eval                                                           # replay every case in ~/.ion/eval-cases and grade it
npm run eval -- first-run --no-judge                                   # one case, rules only
```

`eval/rules.ts` checks for:
- filler openers ("Let me think…")
- more than a couple of words after an approval
- re-answering a decision a nod already answered
- goodbye without `end_conversation`
- talking about task status without checking first
- replies over 45 words
- closing offers and sign-offs nobody asked for ("If you want, I can…", "Have a great day")
- two replies to one input

A Claude judge, running on your Claude Code login, also checks for wrong claims about what Ion can do, needless confirmations, the wrong language and unclear approval questions. Results go to `~/.ion/evals/`.

The replay is text only, and tools return what they returned in the recording. It tests what Ion says and which tools it calls, not how it sounds or its timing. Cases are transcripts of your real conversations, so they live in `~/.ion/eval-cases` on your Mac (or `ION_EVAL_CASES`) and never in the repo. On the first live session (case `first-run`), the problem count dropped from 111 in the recording to 11 in the replay.

## Self-review

When a conversation ends, ion-core reviews its recording (`ion-core/src/retro.ts`). If ion-core restarted mid-conversation, it reviews the missed ones from the last day when it starts. It looks for:
- the eval rules above, on what Ion actually said. Most need two hits in one conversation; serious ones (an id said out loud, a goodbye without `end_conversation`, a question sent off as a task…) count once.
- voice backend errors, three or more of the same kind, such as GPT-Live rejecting a message Ion sends.
- voice tools that returned an error.
- slow replies: a typical reply time over `ION_RETRO_SLOW_MS`.

Each problem becomes an item on the improvement list, marked as found by Ion, with where it happened as evidence. For speech problems, the conversation is also saved as an eval case (`retro-<session>`), so a fix can be checked with `npm run eval -- retro-<session> --no-judge`. The build worker is told about it.

You stay in charge:
- Ion only proposes. Its own findings are never built without your "build it", even in `auto_small` mode.
- The same problem again adds evidence to the open item rather than a new one. After three sightings it's rated as frequent.
- A problem you parked or dropped is not raised again. One that comes back after its fix was merged is filed again, as "…, again".
- At most `ION_RETRO_MAX_PER_DAY` new items a day, worst first. What doesn't fit waits and is filed first on a later day.
- You hear about new findings through "what's new?", never as an interruption.

Each conversation's numbers (reply times, interruptions, errors, rule hits, prompt version) go to `~/.ion/retro.jsonl`, and the state to `~/.ion/retro.json`.

```bash
cd ion-core
npm run retro                        # the last 5 conversations: numbers and what Ion would file (writes nothing)
npm run retro -- --all               # every conversation in ~/.ion/sessions
npm run retro -- --apply --all       # file the findings through the running ion-core (daily cap applies)
```

## Voice benchmark (GPT-Live vs Realtime)

Realtime is ion-ear's default voice backend and GPT-Live an experimental alternative. `npm run bench:voice` compares the two, both given Ion's real instructions, context and tools. Each run speaks one synthetic request (generated once into `~/.ion/bench/audio`) at real-time pace. Tools return the eval stand-ins, so nothing real runs and nothing is sent. It records tool choice, latency, barge-in handling and cost to `~/.ion/bench/`.

```bash
npm run bench:voice -- --case lookup                               # one request, on ION_VOICE_BACKEND (realtime)
npm run bench:voice -- --backend live --case lookup                # the same on GPT-Live
npm run bench:voice -- --backend live --case lookup --barge chit   # interrupt the reply with another question
npm run bench:voice -- --all --runs 3                              # both backends, every case, plus barge-ins
npm run bench:voice -- --all --backend realtime                    # every case on one backend
npm run bench:voice -- --summary ~/.ion/bench/<file>.jsonl         # re-print a summary
```

On GPT-Live, Ion's tools go to a Responses backend (`ION_LIVE_DELEGATE_MODEL`) through delegation; see `ion-core/src/live.ts`. Each run costs about a cent and uses `OPENAI_API_KEY`.

## Status

**Verified:**
- The live voice loop with AirPods Pro: workers, spoken decisions and nods.
- 83 unit tests in `ion-core` (`npm test`), including the improvement loop against a throwaway git repo and the auto-restart rules.
- The eval replay of the first session.

**Not yet verified on hardware:**
- The new ear behaviour: ending the conversation, switching voices, recording, the timing events, and ignoring the stem event when the AirPods connect.
- Nod and shake thresholds, which still need tuning.
- The improvement loop end to end, with a real worker build and a live voice session (unit-tested with a fake worker only).

**Known limits:**
- Bluetooth range, and the laptop must stay awake.
- With an ad-hoc signature, macOS may ask for permissions again after each rebuild. Set `ION_SIGN_IDENTITY` to a real signing identity to avoid that.
- Claiming "now playing" for stem presses can conflict with music apps.
- The wake phrase uses Apple's general speech recognizer, biased toward "Ion", so it can still miss. It is only tested on synthetic voices so far. Tune `wakePhrases` from what `ear.log` shows it heard.

## Next

- **Phase 1:** keep running with the lid closed, and start both parts at login (launchd).
- **Phase 2:** an iPhone app as the audio side (AirPods → iPhone → WebRTC), with ion-core as the server it talks to. ion-ear's audio and session code is meant to move to iOS.
