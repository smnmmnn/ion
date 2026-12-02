# Spike: Gemini Live as Ion's voice

Status: prototype on branch `spike/gemini-voice`, not merged. OpenAI Realtime stays the default. Gemini runs only when you switch to it.

## Why

On the call with Peter on 1 December 2026, Clarity came up: they moved their voice from OpenAI to Gemini because Gemini got much better at Thai and other languages their prospects speak, and the experience has been good. Peter also records his calls with Gemini, and Gemini's voice came up as "super good". The question for Ion: is Gemini Live better than GPT Realtime for one person talking to their Mac through AirPods, and at what cost?

What we need from it, based on how Ion works today:
- Stay fast and short. Most answers are one sentence, said once, after any tool call.
- Call Ion's 26 tools reliably: lookup, dispatch_task, answer_decision, and the rest.
- Let you talk over it, and stop at once.
- Hear "Ion", "Claude", "task" and project names correctly. A spoken yes is checked against the transcript.
- Keep the API key in ion-core and send audio straight from the ear to the provider.
- Switch back in seconds.

## What the prototype does

- `npm run voice -- gemini` switches the next session to Gemini Live (`gemini-3.8-live`). `npm run voice -- realtime` switches back, and `npm run voice -- default` goes back to what `.env` says. ion-core writes the choice to `~/.ion/voice-backend` and asks the ear for a fresh session after its current reply, so the next "hey Ion" uses the new backend. You don't need to restart anything.
- `ION_VOICE_BACKEND=gemini` in `ion-core/.env` makes Gemini the default instead. It's `realtime` unless you set it.
- Both backends get the same instructions, context and tools, built in one place (`src/realtime.ts`). Gemini's setup is derived from them in `src/gemini.ts`.
- ion-core makes a single-use Gemini token. The ear connects to Google with it (`GeminiLiveClient.swift`), behind the same `VoiceSession` switch the GPT-Live trial used.
- Each session log records the backend and model. Both backends now log token `usage` events, so cost can be compared from real conversations. `npm run retro` and the ion-review skill read the same logs for both.

| Setting | Default | What it does |
|---|---|---|
| `ION_VOICE_BACKEND` | `realtime` | `gemini` uses Gemini Live for voice |
| `GEMINI_API_KEY` | — | Needed for the gemini backend. Use a paid-tier key |
| `ION_GEMINI_MODEL` | `gemini-3.8-live` | Gemini Live model |
| `ION_GEMINI_VOICE` | `Kore` | Gemini voice |

What's not done yet: session resumption (Gemini closes a connection after about 10 minutes, and Ion then starts a fresh session, losing what was said), Ion's word hints for the transcriber, a Gemini half of `bench:voice`, and locking the token to Ion's setup.

## How to compare

1. **Benchmark (offline, about an hour).** Add Gemini to `npm run bench:voice`, the way GPT-Live was before it was removed in `beecd31`. Run `--all --runs 5` on both. This measures the right tool picked, the time from the end of speech to the first audio, barge-in, and cost per case, using the same synthetic audio for both.
2. **Live A/B through the AirPods (2 to 3 days).** Switch backends each half-day with `npm run voice`. Do your normal work, plus a fixed script once per backend: a lookup, a task, a status question, a decision answered by voice and by nod, an interruption mid-answer, dictation, and a German sentence. Write one line after each block: what felt better or worse.
3. **Score** from the session logs and the bench results against the criteria below, then decide.

## Evaluation criteria

| Criterion | How it's measured | Good enough for Gemini |
|---|---|---|
| Latency | `turn_latency` p50/p90 in the bench, where end of speech is known. Live numbers only if Gemini sends `voiceActivity` | p50 no worse than Realtime + 150 ms |
| Stability | Sessions closed early, `goAway`, setup errors and failed replies per hour, from `ear.log` and the retro alarm | No more than Realtime; no lost context inside 10 minutes |
| Transcription accuracy | Your words as logged vs what you said, on the fixed script: Ion, Claude, task, project names; spoken yes/no read correctly | Equal on names; no misread yes or no |
| Interruption handling | Bench `--barge` and live: time to silence after you cut in, and whether it repeats what you didn't hear | Stops within about 300 ms; no replaying what was cut off |
| Tool use | Right tool picked in the bench; eval rules such as `done_on_dispatch` and `spoken_id` on live transcripts | Same pass rate as Realtime |
| Cost | `usage` events × price, per conversation minute | Clearly cheaper, or worth the price if it's clearly better |
| Safety | A decision is never answered without your clear yes; no ids or internal tags read aloud; data terms | Zero wrong approvals; paid-tier terms |
| Integration complexity | Extra code to keep both backends, and features that don't map across | Small and well-contained, or Gemini replaces Realtime outright |

## Dependencies

- **API key:** a Gemini API key from Google AI Studio, on a billed (paid) project, as `GEMINI_API_KEY` in `ion-core/.env`. On the free tier Google may use the audio and transcripts to improve its products; on the paid tier it doesn't. That matters here, because Ion hears emails, names and decisions.
- **Pricing (paid tier, per million tokens):**

  | | Audio in | Audio out | Text in | Text out |
  |---|---|---|---|---|
  | Gemini 3.8 Live | $3 (about $0.005/min) | $12 (about $0.018/min) | $0.75 | $4.50 |
  | GPT Realtime 2.1 | $32 | $64 | $4 ($0.40 cached) | $24 |

  On audio alone, Gemini is roughly 4 to 10 times cheaper. But Ion's instructions and tools come to about 30,000 characters (around 7,500 tokens), and both providers bill that context again on every turn. OpenAI caches it at $0.40 per million; whether Gemini Live caches it isn't clear. So measure it with the `usage` events rather than trusting the headline. The Gemini prices come from Google's pricing page.
- **Permissions:** nothing new on the Mac. The ear already has the microphone and Bluetooth. Outbound WebSocket to `generativelanguage.googleapis.com`.
- **Infrastructure:** none. Like Realtime, ion-core makes a token and the ear talks to Google directly. Ephemeral tokens are still a preview feature on Google's side, and `v1beta` only.

## Risks

- **Tool calling is the biggest unknown.** Ion's 26 tools and long instructions are tuned on Realtime. Gemini may pick tools differently, talk before calling them, or call them while the user is still speaking.
- **Interruptions lose information.** Gemini has no `truncate`, so after you cut in it assumes you heard the whole reply. "Say it again" logic and decisions spoken over may suffer.
- **Session length.** Connections end after about 10 minutes. Without resumption, a long conversation loses its context mid-way. Resumption is the first thing to add if Gemini looks good.
- **Latency data.** If Gemini doesn't send `voiceActivity`, the ear estimates end of speech and live `turn_latency` is wrong. Trust the bench numbers then.
- **Previews.** Ephemeral tokens are in preview, and a forum report says reconnecting with a single-use token can fail. Models and prices have moved several times this year.
- **Two backends cost upkeep.** GPT-Live was added and removed in the same day (`f0e6588`, `beecd31`). If Gemini isn't clearly better, remove it the same way rather than keep both.
- **Prompt drift.** The prompt hash (`promptVersion`) is the same for both backends, so an eval replay doesn't tell them apart. Filter by `backend` in the session log.

## Reversal

Run `npm run voice -- realtime`, or delete `~/.ion/voice-backend`. Nothing changes for Realtime unless you switch: same prompt, same tools, same code path. To remove the spike, drop the branch.
