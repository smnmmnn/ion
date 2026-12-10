---
name: recall
description: Find what was said, asked, decided or done earlier with Ion or in any agent's session on this Mac. Use for "what did we decide about", "where did we leave off", "what did I ask yesterday", "did that ever finish", or whenever earlier context would help.
---

# Recall

Nothing is summarised into a memory. Everything that happened is kept raw, and you search it when asked. Search first, read the hits in full, then answer with when it happened. If two records disagree, the newest wins, and say that it changed.

## Where the record is

| What | Where | How to search |
|---|---|---|
| Every thread, question, answer and result | The board | `vb read ion --text "<words>"`, `vb read <id>` for one thread, `vb read ion --label state=needs_you` |
| Every word spoken with Ion, and when | `~/.ion/record.jsonl` | `grep -i "<words>" ~/.ion/record.jsonl`; lines with `"role":"user"` are the user's words |
| Each thread's full work | Its host's own session: Claude Code in `~/.claude/projects/*/<session>.jsonl`, Codex in `~/.codex/sessions/**/rollout-*<session>.jsonl`, Gemini in `~/.gemini/tmp/*/chats/`, Grok Build in `~/.grok/sessions/` | The thread's `session` label on the board is the session id; `grep -rl` it in those folders |
| Conversations with the first Ion, up to 7 Dec 2026 | `~/.ion/sessions/*.jsonl` and `~/.ion/tasks.json` | `grep -il "<words>" ~/.ion/sessions/*.jsonl` |

`vb` is the Vercel Board command line. If it isn't on the path, use `npx @vercel/board`. `BOARD_URL` is already set in Ion's threads.

Prefer exact words and names over guesses. Try a second spelling when a name finds nothing: speech recognition gets names wrong.
