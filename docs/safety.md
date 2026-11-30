# Safety: what Ion may do without asking

## Autonomy

How often workers ask you first. Change it with `set_autonomy`, by saying "stop asking me" or "auto mode". It's saved in `~/.ion/settings.json`, and you can also set it for a single task.

- **careful:** asks before anything unfamiliar.
- **balanced** (default): asks only before risky steps.
- **autonomous:** never asks. Ion warns you once that workers will then push and send without asking.

## The permission policy

`ion-core/src/policy.ts` decides, step by step, what a worker may do.

These run without asking: reading, edits inside the task's project, and local build or test commands.

These become a spoken question first: `git push`, `rm -rf`, publishing, deploying, edits outside the project, and connector actions that send, create or delete.

Shell commands are split up with their quotes kept intact. So `grep 'a|b' file | tail`, and loops or subshells made only of read-only commands, run without asking. Flags that write, such as `find -delete` or `sed -i`, still ask.

## Answering a question

Answer by voice, or nod or shake your head. Each question is answered once: a repeat, like a double nod or the voice model repeating your nod, is ignored. `npm test` in `ion-core` checks the policy and how answers are handled.

## Connectors

Ion reaches outside services such as Gmail, Notion or Slack only through Claude connectors (`ion-core/src/services.ts`). It has none of its own: no bot tokens, no custom MCP servers, no scripts that call a service's API.

- You add a connector at claude.ai under Settings → Connectors. Sign-in and what it grants belong to Claude.
- ion-core reads your connectors with `claude mcp list` every 30 minutes and tells the voice model which ones are signed in.
- On top of that, Ion's policy decides per tool call: lookups only get the read tools, and a task asks you before a connector action that sends, posts, schedules or changes something.
- If you ask Ion to add a connector ("can you add Slack?"), it tells you where to add it and doesn't start a task. The eval rule `connector_dispatched` flags a task started for this.
