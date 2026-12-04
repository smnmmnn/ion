# Configuration

## ion-core

ion-core reads `ion-core/.env`. `ion-core/.env.example` lists the settings.

| Setting | Default | What it does |
|---|---|---|
| `OPENAI_API_KEY` | — | Needed for voice |
| `OPENAI_ADMIN_KEY` | — | Optional. Lets `spending` include OpenAI costs |
| `ION_REALTIME_MODEL` | `gpt-realtime-2.1` | Realtime model |
| `ION_VOICE` | `marin` | Voice |
| `ION_PROJECTS_ROOT` | `~/Dev` | Where "in the X project" is looked up |
| `ION_TERMINAL` | `Terminal` | Where "my controls" opens a task: `Terminal`, `iTerm`, or a command with `{command}` in it, like `open -na Ghostty --args -e /bin/zsh -lc {command}` |
| `ION_DEFAULT_CWD` | `~` | Working folder for tasks without a project |
| `ION_WORKER_MODEL` | your Claude Code default | Model for workers |
| `ION_WORKER_CHROME` | on | `0` stops tasks from using your Chrome |
| `ION_COMPUTER_USE` | `look` | Computer use, in on-screen sessions only. `look`: look and navigate in allowed apps on its own, never a click or keystroke. `control` (full control, off unless set): every click and keystroke is asked. `off`: none. Anything else counts as `off`. See [Computer use](computer-use.md) |
| `ION_LOOKUP_MODEL` | `claude-haiku-5-5` | Model for quick lookups |
| `ION_LOOKUP_TIMEOUT_MS` | `25000` | When a lookup gives up |
| `ION_LULL_MS` | `4000` | Quiet time before a "soon" update is spoken |
| `ION_GAP_MS` | `1500` | Quiet time mid-conversation before a "now" update (decision, failure) is spoken |
| `ION_SOON_MAX_WAIT_MS` | `20000` | A "soon" update that has waited this long for a lull is spoken at the next short gap instead |
| `ION_LOG_REDACT` | on | `0` stops masking email addresses and the home folder in logs. See [Open-sourcing Ion](open-source.md#personal-data-in-logs) |
| `ION_TIMEZONE` | the Mac's | Time zone for `current_time` |
| `ION_IMPROVE_BUDGET_USD` | `3` | Spending limit per improvement build |
| `ION_BASE_BRANCH` | `main` | The repo's main branch: improvements are built from it and merged into it |
| `ION_REPO` | this repo | Repo the improvement loop builds and merges in. ion-core writes it to `~/.ion/repo` at startup so installed skills can find the repo |
| `ION_RETRO` | on | `0` stops the numbers and the voice-error alarm after each conversation. See [Self-review](self-review.md) |
| `ION_EVAL_CASES` | `~/.ion/eval-cases` | Where eval cases (conversation transcripts) are kept, outside the repo |
| `ION_PORT` | `7811` | Port ion-core listens on (this Mac only) |
| `ION_HOME` | `~/.ion` | Where tasks, settings and logs live |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code's folder, the same setting Claude Code uses. Ion reads your Claude memory and Claude Code history from it to answer questions about the past ([recall](design/recall.md)) |
| `ION_PHONE` and the other `ION_PHONE_*` settings | off | The phone prototype. See [Ion on your phone](phone.md#settings) |
| `ION_RELOAD_DEBOUNCE_MS`, `ION_RELOAD_BUSY_POLL_MS`, `ION_RELOAD_TYPECHECK` | see [Development](development.md) | `npm run dev` only |

`ION_VOICE` is only the starting voice. Once you change the voice or autonomy by voice, `~/.ion/settings.json` wins over `.env`; remove the entry there to go back to `.env`.

## ion-ear

ion-ear reads `~/.ion/ear.json`. See [The ear](ear.md) for every key.

## Files in ~/.ion

| File | What's in it |
|---|---|
| `settings.json` | Autonomy and voice |
| `phrasing.json` | Your own wording for what Ion says. See [How Ion works](how-it-works.md#phrasing-templates) |
| `ear.json` | Ear settings |
| `tasks.json` | The task list |
| `updates.json` | Updates you haven't heard yet, and when the AirPods came out. See [How Ion works](how-it-works.md#when-youre-away) |
| `phone-token`, `phone-push.json` | The phone's pairing code, and the push signing key and subscribed devices (both private). See [Ion on your phone](phone.md) |
| `feedback.json` | The improvement list |
| `computer-use.json` | The apps computer use may touch. Without it: Grok Bot, Notion, Figma and Messages. See [Computer use](computer-use.md#the-allowlist) |
| `services.json` | The last list of your Claude connectors, so Ion still knows them right after a restart |
| `sessions/`, `core.log.jsonl`, `ear.log` | Logs. See [Development](development.md#logs) |
| `eval-cases/`, `evals/` | Eval cases and results. See [Evals](evals.md) |
| `retro.json`, `retro.jsonl` | Which conversations were checked, and the numbers for each |
| `last-review` | When the last `ion-review` ended; the next one starts from there |
| `token` | The key ion-ear uses to talk to ion-core |
