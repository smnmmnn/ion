---
name: recall
description: Find what was said, asked, decided or done earlier with Ion or in any agent's session on this Mac, and tell the user what they have been working on. Use for "what did we decide about", "where did we leave off", "what did I ask yesterday", "did that ever finish", "what have I been working on", "what did I do today / this week", "what did Ion do", "which sessions are still open", to find a past session about something, or whenever earlier context would help.
---

# Recall

Nothing is summarised into a memory. Everything that happened is kept raw, and you search it when asked. Search first, read the hits in full, then answer with when it happened. If two records disagree, the newest wins, and say that it changed. Read only: never change, resume or delete a thread or a session.

## Where the record is

| What | Where | How to search |
|---|---|---|
| Every thread Ion or another agent ran, with its questions, answers and result | The board | `vb read ion/ --text "<words>"`, `vb read ion/ -n 50` for the latest, `vb read <id>` for one thread, `vb read ion/ --label state=needs_you` |
| Every word spoken with Ion, and when | `~/.ion/record.jsonl` | `grep -i "<words>" ~/.ion/record.jsonl`; lines with `"role":"user"` are the user's words |
| Each thread's full work | Its host's own session: Claude Code in `~/.claude/projects/*/<session>.jsonl`, Codex in `~/.codex/sessions/**/rollout-*<session>.jsonl`, Gemini in `~/.gemini/tmp/*/chats/`, Grok Build in `~/.grok/sessions/` | The thread's `session` label on the board is the session id; `node sessions.mjs --show <session id>` prints it, or `grep -rl` it in those folders |
| The user's own sessions, started in the Claude app, in a terminal or by a schedule | The same session folders | `node sessions.mjs`, below |
| Conversations with the first Ion, up to 7 Dec 2026 | `~/.ion/sessions/*.jsonl` and `~/.ion/tasks.json` | `grep -il "<words>" ~/.ion/sessions/*.jsonl` |

`ion/` is the `ion` channel and every topic channel under it, like `ion/ion-dev`; plain `ion` misses the topic channels. `vb` is the Vercel Board command line. If it isn't on the path, use `npx @vercel/board`. `BOARD_URL` is already set in Ion's threads; elsewhere it is `http://127.0.0.1:4100/api/board`.

Prefer exact words and names over guesses. Try a second spelling when a name finds nothing: speech recognition gets names wrong.

## What the user has been working on

Two places hold it: the board for everything Ion and the other agents ran, and `sessions.mjs` (next to this file) for the sessions the user started themselves, which never reach the board.

```bash
node <this skill's folder>/sessions.mjs --since today
```

- `--since`: `today`, `yesterday`, `24h` (the default), `3d`, or a date like `2026-12-01`. "This week" is `7d`.
- `--source app|terminal|scheduled|script`: only one kind. Ion's own threads are left out, because the board tells them better; `--source ion` lists their sessions anyway.
- `--grep <words>`: only sessions that mention it. `--show <session id>`: one whole session, the end first to read.

Each line has the times, where it ran, the title, folder and branch, what was asked, how it ended, sentences from its last reply that sound open ("not committed", a question), and its commits. One active in the last 15 minutes may still be running: say it's in progress. To check whether work really landed, look at the repo: `git -C <folder> status` and `git -C <folder> log --oneline -10`.

Report short enough to say aloud. Lead with the count and the split, group by project or topic, not by session, and end with what's open: a reply that says "not committed" or "not pushed", a question the user never answered, a board thread that failed or needs them. Scheduled runs get a line only when they did something; scripts are noise unless asked. No ids, paths or branch names unless the user asks. Sessions can hold private things: report only what the user needs, and don't copy transcripts into files or other tools.
