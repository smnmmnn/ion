---
name: ion-review
description: Review Ion's recent voice conversations for what actually went wrong (Ion acting without a clear yes, wrong answers about itself, confusing questions, wasted tasks, the user having to repeat or correct it), check each problem against Ion's code, and file the ones the user picks on Ion's improvement list. Use when asked to review Ion's conversations, run a retro or self-improvement pass on Ion, or "look at how this morning went".
---

# Reviewing Ion's conversations

Ion's automatic check after each conversation only counts things (reply times, errors, wording slips). This review is the part that needs judgment: read what happened, find where it went wrong for the user, and work out why from the code. Each finding comes with evidence and a cause, never a guess.

Ion's data is in `~/.ion`. The Ion repo is wherever it was cloned: start with `ION_REPO="${ION_REPO:-$(cat ~/.ion/repo)}"` (ion-core writes `~/.ion/repo` when it starts). Its docs are in `$ION_REPO/docs`, code in `$ION_REPO/ion-core/src` and `$ION_REPO/ion-ear/Sources`. `transcript.sh` sits next to this SKILL.md.

## 1. Gather

- Transcript of the conversations since the last review: `<this skill's folder>/transcript.sh > <scratch>/transcript.txt` (or pass session files the user named, from `~/.ion/sessions/`). Read all of it. Times are UTC; give the user local times.
- The numbers: `cd "$ION_REPO/ion-core" && npm run retro`. Use them as hints, not findings: rule hits flag wording slips, and some are false alarms (a long answer the user asked for, a task the user asked for).
- The improvement list: `~/.ion/feedback.json`. Don't refile what's already open; note items whose status is wrong (e.g. "ready" but already in `git log main`).
- `git -C "$ION_REPO" log --oneline -20`: what changed during the conversations. A problem after its fix was merged may just mean the fix wasn't loaded yet (ion-core reloads when idle; the ear needs `./ion`).

## 2. Look for what went wrong for the user

Most real problems show up in the user's words, not Ion's:
- **Confusion or correction:** "What are you talking about?", "What exactly?", "Come again?", "That's not what I said", "I didn't make a decision", "You didn't tell me", asking the same thing twice.
- **Acting without a clear yes:** a decision, merge or discard right after a mumble, an unrelated "yeah" or a "no".
- **Questions the user couldn't answer:** approvals that read out commands, merge questions that don't say what changes.
- **Wrong claims:** anything Ion says about itself (where things are stored, how a feature works, what it can't do). Check every one against `docs/` and the code.
- **"I can't" when a task could,** or a task started when a quick lookup or a plain answer would do.
- **Reported too early or not at all:** "done" before the task finished, results that never got spoken, tasks that depended on each other started in parallel.
- **Wasted work:** the same task started several times, tasks that couldn't succeed (see `cost` in `task.finished`).
- **Voice problems:** failed or cancelled replies in a row, long silences, the wake phrase or names misheard, replies to noise.

## 3. Check each one

For each candidate, find the cause in the code or docs and note it as `file:line`. Drop the ones that turn out fine. Say when you can't tell.

## 4. Report

Rank by what matters to the user: safety and trust first (acting without consent, sending or merging), then wrong information, then friction (wasted turns, cost), then wording. For each: one line on what happened with the local time and a short quote, the cause, and a proposed fix. Plain words, short. Mention what's stale on the improvement list.

## 5. File what the user picks

Only after the user says which ones. If you're running as an Ion task with nobody at the keyboard, end with the ranked list and stop; the user picks later by messaging the task.

File them through the running ion-core, which keeps the list:

```bash
curl -s -X POST "http://127.0.0.1:${ION_PORT:-7811}/feedback" \
  -H "Authorization: Bearer $(cat ~/.ion/token)" -H "Content-Type: application/json" \
  -d @<scratch>/findings.json
```

`findings.json` is `{"items":[{"summary":"…","what":"…","kind":"bug|improvement|skill","area":"voice|tasks|lookup|memory|decisions|ear|skills|other","impact":1-3,"frequency":1-3,"urgency":1-3,"effort":1-3,"evidence":"review <date>, conversation <id>, <local time>: \"<quote>\""}]}`. `summary` is one short speakable line; `what` says what happened, the cause with `file:line`, and the fix. Items are marked as Ion's own findings. Never build or merge them: the user says "build it" to Ion.

Then mark the review done: `touch ~/.ion/last-review`.
