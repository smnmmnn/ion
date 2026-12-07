# Skills and the skills registry

A skill is a written how-to that tasks follow for one kind of job, like checking LinkedIn or using the Mac's apps. Each skill is a folder with a `SKILL.md`, installed into `~/.claude/skills` so every Claude Code task can use it.

## Where skills live

- **The skills repo** (planned: a separate `ion-skills` repository). It holds the skill folders and one manifest, `registry.json`, that lists them. Keeping skills apart from Ion's code lets people add or fix a skill without touching ion-core, and lets Ion read the list without cloning its own repo.
- **This repo** keeps a seed copy in `skills/registry.json` and the skills Ion ships with (LinkedIn, Mac apps, Ion review, catching up on Claude.ai chats, the work log of Claude Code sessions, and Grok Bot chats). Until the skills repo exists, that seed copy is the registry.

## The manifest

`registry.json` has `registryVersion` (now `1`) and a list of `skills`. Each entry says:

| Field | What it says |
|---|---|
| `name`, `version`, `description` | Which skill, and what it's for in one sentence |
| `capabilities` | What it lets a task do, as ids like `linkedin.read` or `mac.apps.act` |
| `triggers` | Words in a request that mean the skill would help ("linkedin", "connection request") |
| `requires` | Connectors (`services`) and whether it needs the user's Chrome (`chrome`) |
| `permissions` | Every kind of access it uses, each with `access` and a plain `what` |
| `install` | How to install it. Now only `copy-dir`: copy `path` (from `repo` at `ref`, if given) into `~/.claude/skills/<name>` |

`access` is one of:

- **read**: looks only. Nothing changes anywhere.
- **sensitive**: reads private data, such as messages, money or health.
- **act**: sends, posts, creates, changes or deletes something as the user.

ion-core checks every entry when it loads the manifest (`ion-core/src/skills.ts`). An entry with no permissions listed is rejected, so a skill can't leave out what it does.

## Knowing which skills are installed

At the start of each conversation ion-core reads the skills in `~/.claude/skills` and tells the voice model their names and the first sentence of each description (`describeSkills`). That's how Ion can answer "what skills do you have?" or "what can you do?" by name.

## Recommending a skill

When a request needs something Ion can't do yet, `recommendSkills` looks for skills that aren't installed and whose triggers or capabilities match the request. It returns at most two, read-only ones first, each with one sentence Ion can say.

The rules:

- **Recommending is read-only.** Ion only says a skill exists and what it would do. It never installs one on its own.
- **Installing always needs a spoken yes**, because a skill is instructions that tasks will follow.
- **A skill that can act or reads private data is flagged `needsYes`.** Ion says so when it suggests it ("It can also act for you, so it asks before sending or changing anything").
- **Using a skill doesn't bypass the [permission policy](safety.md).** Sending messages, changing data or using a sensitive service still asks you first, whatever the skill says.

## Adding a skill to the registry

1. Add the folder with its `SKILL.md` (name and description in the frontmatter).
2. Add an entry to `registry.json` that lists every permission honestly.
3. Run `npm test` in `ion-core`: it checks the manifest and that each entry points at a real `SKILL.md`.

Skills you build by voice through the [improvement loop](feedback-loop.md) still land in `skills/` and are installed when you merge them.

## Grok Bot chats

The `grok-bot` skill lets a task read your Grok Bot chats without clicking or a browser: the app keeps a copy of its chats on the Mac, and the skill's small script lists them (which bots are waiting for you, which are unread) and reads one. If the copy is stale, the task opens Grok Bot in the background so it syncs. Sending a message is asked by voice first, then typed into the app; that needs Accessibility, and if the app gives no way to reach the chat by keyboard, Ion says to do it on screen with "my controls".

## Not built yet

- The separate skills repo, and fetching its `registry.json` (pinned to a commit) instead of the seed copy.
- A voice tool that calls `recommendSkills` when Ion can't do something, and one that installs a skill after your yes.
