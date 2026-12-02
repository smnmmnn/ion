# What Ion says comes from templates; ids ride in a tag that is never read aloud

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Everything Ion says about tasks, decisions and improvements should be easy to tune without a code change. Internal ids (t3, d4, f12) are needed for tool calls, but they mean nothing to the user and should never be spoken. Users refer to tasks by what they are ("the login fix").

## Decision
- All phrasings are templates in `DEFAULT_PHRASES`. Any of them can be overridden in `~/.ion/phrasing.json`, e.g. `{ "taskDone": "Finished {title}. {summary}" }`. The file is read fresh each time, so edits apply without a restart.
- Placeholders are `{name}`. Unknown or empty ones collapse cleanly. Titles and summaries are put in quotes, so the voice model knows where a name starts and ends.
- Templates never hold ids. `notice` adds a trailing `[ref: task t3]` tag. The voice model uses it for tool calls and doesn't read it aloud.
- Some templates are notices ion-core sends for the voice model to relay. Others are examples of how the voice model itself should speak, put into its instructions by `speakingExamples`.
- Since ids are never spoken, `TaskStore.find` finds a task by id or by words from its title: exact id first, then the task whose title shares the most words, active tasks first.

## Consequences
- Putting ids into templates makes Ion read them out.
- Caching the overrides means edits need a restart.
- Dropping the quotes makes titles run into the sentence around them.
- `refsIn` in attention.ts parses the same tag format; changing it breaks `Attention.forget`.

## Where
- `ion-core/src/phrasing.ts`: `DEFAULT_PHRASES`, `template`, `phrase`, `notice`, `ref`, `speakingExamples`
- `ion-core/src/store.ts`: `TaskStore.find`
