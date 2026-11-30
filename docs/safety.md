# Safety: what Ion may do without asking

## Autonomy

How often workers ask you first. Change it with `set_autonomy`, by saying "stop asking me" or "auto mode". It's saved in `~/.ion/settings.json`, and you can also set it for a single task.

- **careful:** asks before anything unfamiliar.
- **balanced** (default): asks only before risky steps.
- **autonomous:** never asks. Ion warns you once that workers will then push and send without asking.

## The permission policy

`ion-core/src/policy.ts` decides what a worker may do, in two layers:

1. **Claude Code's own permission rules** (`WORKER_PERMISSIONS`). Reading, edits inside the task's project, and local build or test commands run without asking. Claude Code parses each shell command itself (quotes, pipes, `&&`, subshells, `$(…)`, redirects), so `grep 'a|b' file | tail` runs, while `ls && rm -rf build`, a nested command, or a flag that writes, such as `find -delete`, doesn't get through on a read-only rule.
2. **Ion's risk check** for everything else. A step is risky when it's outbound, destructive or outside the project: `git push`, `rm -rf`, publishing, deploying, writing outside the project, and connector actions that send, create or delete. In balanced mode only risky steps become a spoken question. In careful mode every step that isn't covered by a rule does, including commands that run code, like `npm run build`.

## Answering a question

Answer by voice, or nod or shake your head. Each question is answered once: a repeat, like a double nod or the voice model repeating your nod, is ignored. `npm test` in `ion-core` checks the policy and how answers are handled.

## Connectors

Ion reaches outside services such as Gmail, Notion or Slack only through Claude connectors (`ion-core/src/services.ts`). It has none of its own: no bot tokens, no custom MCP servers, no scripts that call a service's API.

- You add a connector at claude.ai under Settings → Connectors. Sign-in and what it grants belong to Claude.
- ion-core reads your connectors with `claude mcp list` every 30 minutes and tells the voice model which ones are signed in.
- On top of that, Ion's policy decides per tool call: lookups only get the read tools, and a task asks you before a connector action that sends, posts, schedules or changes something.
- If you ask Ion to add a connector ("can you add Slack?"), it tells you where to add it and doesn't start a task. The eval rule `connector_dispatched` flags a task started for this.
