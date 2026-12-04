---
name: work-log
description: Tell the user what they have been working on in Claude Code: the tasks Ion ran for them and the sessions they started themselves in the Claude app or the terminal, with what each was about, where it ended and what is still open. Use when asked "what have I been working on", "what did I do today / this week", "what did Ion do", "which sessions are still open", or to find a past Claude Code session about something.
---

# What the user has been working on

Every Claude Code session on this Mac is saved, whoever started it. This skill reads them all and tells the user what they worked on, short enough to say aloud. Read only; never change, resume or delete a session.

`sessions.mjs` sits next to this SKILL.md and does the reading. Run it with `node`.

## Where the sessions come from

| Source | How it's told apart |
|---|---|
| **Ion** | Started by an Ion task. Titled `[ion t141] <task title>` and listed in `~/.ion/tasks.json`, which also has the task's status and spoken summary. Other copies of Ion (like the phone copy in `/private/tmp/ion-phone-test`) keep their own `tasks.json`; their tasks are marked "from the Ion at …" and are the user's real work too. Ion tasks the user later continued by hand say so. |
| **App** | Started in the Code tab of the Claude desktop app. Its title comes from the app's own session list. |
| **Terminal** | Started with `claude` in a terminal. |
| **Scheduled** | A scheduled task (like a nightly shift) that ran by itself in the app. Automated, not the user's own work. |
| **Script** | Started by a script (`claude -p`). Usually noise; leave out unless asked. |

Transcripts are in `~/.claude/projects/<folder>/<session id>.jsonl`. The app's session titles are in `~/Library/Application Support/Claude/claude-code-sessions/`. Claude Code deletes transcripts after 30 days unless `cleanupPeriodDays` in `~/.claude/settings.json` says otherwise, so older work may be gone.

## 1. List the sessions

```bash
node <this skill's folder>/sessions.mjs --since today
```

- `--since`: `today`, `yesterday`, `24h` (the default), `3d`, or a date like `2026-12-01`. Pick it from the user's words; "this week" is `7d`.
- `--source ion|app|terminal|scheduled|script`: only "what did Ion do", or only "what did I do myself" (app and terminal).
- `--grep <words>`: only sessions that mention it, for "the session where I worked on the phone app".

Each session gets a line with its times (local), source, title, folder and branch, then what it did (prompts, files edited, commits, the Ion task's status), what was asked, how it ended, the sentences of its last reply that sound open ("not committed", "haven't pushed", a question), and its commit subjects. A session goes under the day it was last active. One active in the last 15 minutes may still be running: say it's in progress, not where it ended. Sessions with no prompts, and the session running this skill, are left out.

## 2. Read further only when needed

The list is usually enough. When a session's ending is unclear, or the user asks about one:

```bash
node <this skill's folder>/sessions.mjs --show <session id or Ion task id, e.g. t141>
```

It prints the conversation (the user's or Ion's prompts and Claude's replies, no tool calls), then the files edited and the commits made. Read the end first: that's where it stopped.

To check whether work is really finished, look at the repo too: `git -C <folder> status` and `git -C <folder> log --oneline -10` for uncommitted changes and what landed, and `git branch` for worktree branches never merged. Several sessions often share one checkout: match each uncommitted file to the session whose "files edited" list has it.

## 3. Report

Lead with the count and the split, then group by project or topic, not by session. Several sessions on one thing are one line. Say who started it only where it matters ("Ion did…", "you…"). Then list what's open.

"Today: 9 sessions in the app and 35 Ion tasks. Ion phone handoff: phase 2 is merged and running, and the Mac ear crash is fixed. Design principles: the page is back, not committed. Recall from past conversations: built, tests pass, not committed. Ion ran mostly small jobs: notes, GPT Live tests, an icon. Open: commit the principles page and the recall work, and one Ion task failed: 'see external Claude Code sessions'."

What counts as open:
- The last reply says "not committed", "not pushed", "haven't…", asks the user something, or offers a next step the user never answered.
- An Ion task whose status isn't `done`, or `done` but its summary names something left for the user.
- Sessions marked "a test run?" (in no Ion's task list) are tests, not the user's work. Mention them only as a count, if at all. Scheduled runs get one line each by name, only when they did something.

Name things plainly and concretely. No session ids, paths or branch names unless the user asks for them. Sessions can hold private things: report only what the user needs and don't copy transcripts into files or other tools.
