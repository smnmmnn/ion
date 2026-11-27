# Ion — Phase 0

A voice-first control layer for your AI agents. Put your AirPods in, say "hey Ion", and talk to agents working on your Mac, without looking at the screen.

```
AirPods ──► ion-ear (Swift menu-bar app)
              finds the AirPods · wake phrase / stem press · nod & shake · plays voice
              │  audio (direct)                    │ tool calls, transcripts, voice state
              ▼                                    ▼
          OpenAI Realtime  ◄── short-lived token ── ion-core (TypeScript, 127.0.0.1:7811)
          (speech to speech)                        tools · task list · attention manager
                                                    │
                                                    ▼
                                         Claude Code workers (Agent SDK)
                                         one session per task, risky steps → spoken decision
```

- **ion-ear** handles everything to do with sound. It watches CoreAudio for a Bluetooth device named "AirPods", then makes it the default input and output. It listens for the wake phrase with on-device speech recognition, and keeps the last 2.5 s of audio so the words right after "hey Ion" aren't lost. It runs a conversation window that closes after 10 s of quiet. It streams audio to the realtime model and plays the replies, and you can interrupt mid-sentence. Stem presses and head nods are handled here too.
- **ion-core** holds the OpenAI key and gives ion-ear a 10-minute token for each realtime session. It runs the voice model's tools (`dispatch_task`, `list_tasks`, `get_task`, `message_task`, `cancel_task`, `answer_decision`, `whats_new`, `list_projects`). It starts a Claude Code session for each task and keeps the task list in `~/.ion/tasks.json`. It decides when to speak to you:
  - **now:** decisions and failures, as soon as nobody is talking.
  - **soon:** finished tasks, after 4 s of quiet.
  - **digest:** held until you ask "what's new?".
- **Permission policy** (`ion-core/src/policy.ts`): reading, edits inside the task's project and local build or test commands run without asking. These become a spoken decision first: `git push`, `rm -rf`, publishing, deploying, edits outside the project, and connector actions like send, create or delete. You answer by voice, or by nodding or shaking your head.

## Run it

```bash
# 1. Core
cd ion-core
cp .env.example .env        # set OPENAI_API_KEY
npm install
npm start                   # listens on 127.0.0.1:7811, writes ~/.ion/token
```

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
| `ION_REALTIME_MODEL` | `gpt-realtime-2.1` | Realtime model |
| `ION_VOICE` | `marin` | Voice |
| `ION_PROJECTS_ROOT` | `~/Dev` | Where "in the X project" is looked up |
| `ION_DEFAULT_CWD` | `~` | Working folder for tasks without a project |
| `ION_WORKER_MODEL` | your Claude Code default | Model for workers |

**ion-ear** reads `~/.ion/ear.json`. All keys are optional:

```json
{
  "listenMode": "wake",
  "wakePhrases": "hey ion,hi ion,okay ion,hey ian,hey eon",
  "windowSeconds": 10,
  "headsetMatch": "AirPods",
  "takeOverDefaults": true
}
```

`"listenMode": "press"` keeps the mic closed until you press the stem. The AirPods then stay in their high-quality, low-drain mode until you start talking. With `"wake"` the mic is always open, so the AirPods are effectively on a call the whole time they're in.

**Stem press:** opens or closes the conversation window, and stops Ion if it is talking.

**Logs:**
- `~/.ion/core.log.jsonl`: everything said, every tool call, every decision.
- `~/.ion/ear.log`: the ear's own log.
- `GET /tasks` (with the token) returns the task list as JSON.

## Status

**Verified:**
- Both parts build. ion-core typechecks, and ion-ear compiles with no warnings.
- Driving ion-core with a fake ear client worked: tool calls, project lookup, task dispatch, the headset greeting, the failure notice and the 401 on a bad token.

**Not yet verified:**
- The live voice loop: no OpenAI key was available, and it needs real AirPods.
- A worker running to completion. In the test, the Claude Code login failed with "OAuth session expired". That may be specific to the sandbox the test ran in.
- Stem-press and nod detection on real hardware. The nod/shake axes and thresholds in `HeadGestures` need tuning.

**Known limits:**
- Bluetooth range, and the laptop must stay awake.
- With an ad-hoc signature, macOS may ask for permissions again after each rebuild. Set `ION_SIGN_IDENTITY` to a real signing identity to avoid that.
- Claiming "now playing" for stem presses can conflict with music apps.
- The wake phrase uses Apple's general speech recognizer, so it misses sometimes. Tune `wakePhrases` from what `ear.log` shows it heard.

## Next

- **Phase 1:** keep running with the lid closed, and start both parts at login (launchd).
- **Phase 2:** an iPhone app as the audio side (AirPods → iPhone → WebRTC), with ion-core as the server it talks to. ion-ear's audio and session code is meant to move to iOS.
