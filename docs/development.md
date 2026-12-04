# Development

## Checks

```bash
cd ion-core
npm run typecheck           # tsc --noEmit
npm test                    # unit tests, including that the docs are up to date
```

GitHub runs both on every push and pull request (`.github/workflows/ci.yml`).

The ear has a few Swift tests for logic that needs no AirPods or mic (so far, which stem events count as a press). Run them on a Mac with `ion-ear/scripts/test.sh`; CI doesn't run them yet.

## Auto-restart

`npm run dev` (`ion-core/scripts/dev.ts`, rules in `src/reload.ts`) watches `ion-core/src`, `.env` and `package.json`. When you or a worker edit Ion, it restarts by itself, carefully:

- A burst of edits gives one restart, 1.5 s after the last change (`ION_RELOAD_DEBOUNCE_MS`).
- The new code must pass `tsc --noEmit` first. If it doesn't, the old server keeps running and the errors go to the log (`reload.blocked`). The next edit tries again. `ION_RELOAD_TYPECHECK=0` skips the check.
- While a task runs (an improvement's tests included), a question waits for you, or a conversation is open, the restart waits (`reload.waiting`). It checks `GET /status` every 5 s (`ION_RELOAD_BUSY_POLL_MS`) and goes ahead once Ion is idle. So a worker editing Ion never kills itself mid-task and you're never cut off mid-sentence. Updates you haven't heard yet don't hold a restart: they're saved in `~/.ion/updates.json` and come back after it. ion-ear reconnects by itself, without greeting you again.
- Type `rs` and Enter in the terminal to restart now (or `./ion restart core --now` when it runs under `./ion`). That skips the wait but not the typecheck, and running tasks are marked failed, as with any restart.
- If the server crashes, it stays down until the next file change.

It only restarts the process: no git, no network. `npm start` runs without a watcher.

## Logs

- `~/.ion/sessions/<id>.jsonl`: one file per voice session. It starts with the model, voice, autonomy level, the exact instructions, and a `promptVersion` hash. Then everything in order, including timing:
  - `ear.turn_latency`: from when you stop speaking to Ion's first sound
  - `ear.notice_latency`, `ear.tool_roundtrip`, `ear.interrupted`
  - `ear.announce_failed` and `notice.requeued`: an update the voice model refused because it was already replying, put back in the queue, or one the conversation ended on before Ion said a word of it (say, the AirPods moved to the phone)
  - when the conversation opened and closed, and how long each update waited before it was spoken
- `~/.ion/core.log.jsonl`: everything, across all sessions.
- `~/.ion/ear.log`: the ear's own log.

## HTTP endpoints

All need the token from `~/.ion/token` as `Authorization: Bearer <token>`.

- `GET /tasks`: the task list as JSON.
- `GET /tasks/overview`: the task list for the task window: grouped, sorted and with a line of detail for each task.
- `POST /tasks/<id>/show`: hands the task to the user in their terminal, the same as saying "my controls" (`give_controls`).
- `GET /status`: `{ runningTasks, pendingDecisions, conversation }`. `npm run dev` uses it to decide when a restart is safe.
- `GET /feedback`: the improvement list.
- `POST /retro`: used by `npm run retro -- --apply`.
- `POST /feedback`: `{ items: [...] }`, adds improvement items. The `ion-review` skill files the findings you picked through it.

## Keeping the docs current

The README says what Ion does, how to install and use it, and links into `docs/`. Details live in `docs/`, one page per topic. When something user-facing changes, update the page it belongs to, or add a page and link it from the README and `docs/README.md`.

Two checks help:
- `ion-core/test/docs.test.ts` (part of `npm test`) fails when a voice tool, setting, npm script or ion-ear setting isn't mentioned anywhere in `docs/`, when a link points to a file that doesn't exist, when a page in `docs/` isn't linked from the README, or when the README grows past 150 lines.
- `.github/workflows/docs.yml` asks Claude to review the docs after code changes land on `main`. If something user-facing changed, it opens a pull request that updates `docs/` in plain words. If the commits taught a lesson that should change how Ion behaves elsewhere, or fixed something marked open, the same pull request adds a sentence to [Design principles](design-principles.md). Most pushes leave that page alone. It never pushes to `main`. It needs a `CLAUDE_CODE_OAUTH_TOKEN` repository secret (make one with `claude setup-token`) and the Claude GitHub app. Without the secret it does nothing.

Write docs plainly: the words you'd use to explain it to a friend, short sentences, examples over definitions.

## Comments

Ion's code has no comments. A comment is allowed only as a rare exception, and even then the rules below come first. Most comments are one of four kinds, and each has a better home:

- **Tautology** (says what the code already says): delete it. If the code isn't clear without it, rename things until it is.
- **Stale** (describes code that has changed): delete it.
- **Excuse** (a hack, workaround, TODO or "for now"): delete it and open a GitHub issue to fix the code. The issue is where the debt is tracked, not the source.
- **Decision record** (why it's done this way, a trade-off, an outside constraint someone might "fix" and break): say it in the commit message, where `git log` and `git blame` find it next to the code. If breaking it would go unnoticed, add a test that fails. If it's about how Ion behaves for the user, it may belong in [Design principles](design-principles.md).

Older decisions are in [`docs/adr/`](adr/README.md), kept as an archive. Don't add new records there.

The rule is enforced with a ratchet, because not every old comment is gone yet:

- `comments-baseline.json` (repo root) says how many comments each file may still have. It only goes down.
- `ion-core/test/comments.test.ts` (part of `npm test`) fails when a file has more comments than its baseline allows, and when it has fewer, so the lower count gets locked in.
- `npm run comments` runs the same check. `npm run comments -- --update` lowers the baseline to what's left. `npm run comments -- --list [path]` lists comments, and `npm run comments -- --stats` counts them.
- A real exception means raising that file's number in `comments-baseline.json` by hand, so it shows up in review. Tooling lines (shebangs, `// swift-tools-version`, `// @ts-expect-error`) don't count.

To clean up a file or folder, run the `/delete-comment` skill in Claude Code (`.claude/skills/delete-comment`).
