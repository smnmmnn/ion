# Safety: what Ion may do without asking

## Autonomy

How often workers ask you first. Change it with `set_autonomy`, by saying "stop asking me" or "auto mode". It's saved in `~/.ion/settings.json`, and you can also set it for a single task.

- **careful:** asks before anything unfamiliar.
- **balanced** (default): asks only before risky steps.
- **autonomous:** never asks. Ion warns you once that workers will then push and send without asking.

## The permission policy

`ion-core/src/policy.ts` decides what a worker may do, in two layers:

1. **Claude Code's own permission rules** (`WORKER_PERMISSIONS`). Reading, edits inside the task's project, and local build or test commands run without asking. Claude Code parses each shell command itself (quotes, pipes, `&&`, subshells, `$(…)`, redirects), so `grep 'a|b' file | tail` runs, while `ls && rm -rf build`, a nested command, or a flag that writes, such as `find -delete`, doesn't get through on a read-only rule.
2. **Ion's risk check** for everything else. A step is risky when it's outbound, destructive or outside the project: `git push`, `rm -rf`, publishing, deploying, writing outside the project, and connector actions that send, create or delete. Text a command feeds to a program through a heredoc (a file's content, a Python script) is data and isn't checked as commands, unless it's fed to a shell. In balanced mode only risky steps become a spoken question. In careful mode every step that isn't covered by a rule does, including commands that run code, like `npm run build`.

Editing a file in place with `sed -i` or `sort -o` counts like any other edit: fine inside the project, risky when it names a path outside it.

The question you hear says what the step does, in the worker's own words ("push the fix to GitHub"), not the shell code. The full command is in `~/.ion/core.log.jsonl` under `permission.ask`.

ion-core starts its own programs (git, osascript, Shortcuts, Claude) directly, never through a shell, and your words only ever reach them as arguments, never as part of a script, so nothing you say can run as code.

## Answering a question

Answer by voice, or nod or shake your head. Each question is answered once: a repeat, like a double nod or the voice model repeating your nod, is ignored. Only your own clear yes or no counts. ion-core checks the words you actually said (`ion-core/src/heard.ts`), not just what the voice model decided you meant, so a mumble ("Běr."), a no that sounds like one ("Nono."), or a "yeah" about something else doesn't answer the question; Ion asks again instead. Yes and no are understood in English, German, French, Spanish and Italian. The same check guards merging and dropping an improvement. `npm test` in `ion-core` checks the policy and how answers are handled.

## Connectors

Ion reaches outside services such as Gmail, Notion or Slack only through Claude connectors (`ion-core/src/services.ts`). It has none of its own: no bot tokens, no custom MCP servers, no scripts that call a service's API.

- You add a connector at claude.ai under Settings → Connectors. Sign-in and what it grants belong to Claude.
- ion-core reads your connectors with `claude mcp list` every 30 minutes and tells the voice model which ones are signed in.
- On top of that, Ion's policy decides per tool call: lookups only get the read tools, and a task asks you before a connector action that sends, posts, schedules or changes something.
- If you ask Ion to add a connector ("can you add Slack?"), it tells you where to add it and doesn't start a task. The eval rule `connector_dispatched` flags a task started for this.

## Computer use

Seeing and driving Mac apps is allowed only in sessions open on your screen ("my controls"), never in background tasks or lookups, and only in allowed apps (at first Grok Bot, Notion, Figma and Messages). By default it is look-only: Ion may look, scroll and switch between those apps on its own, but never clicks or types. Full control is off unless you set `ION_COMPUTER_USE=control`, and then every click, keystroke and drag is asked, even in autonomous mode. Password managers, banking, terminals and System Settings are never allowed. Details in [Computer use](computer-use.md).
