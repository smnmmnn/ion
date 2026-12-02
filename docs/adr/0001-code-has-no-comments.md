# Code has no comments

Status: Accepted. 2026-12-02.

## Context
Most of Ion's code is written and changed by agents, Ion's own workers included. Comments piled up (779 across 78 files, over 1,000 lines). Many said what the code already said, some had gone stale, and some excused a hack, so the hack looked settled and got copied. The comments that did matter, the reasons behind non-obvious choices, were scattered and easy to miss.

## Decision
- No comments in code. A comment is a rare exception, and it needs a reason that fits none of the rules below.
- Says what the code says: delete it, and make the names say it.
- Stale: delete it.
- Excuses a hack, workaround or TODO: delete it and open a GitHub issue (label `comment-excuse`) to fix the code.
- Records a decision: write it up here, in `docs/adr/`, naming the file and function it applies to.
- Enforced by a ratchet: `comments-baseline.json` holds how many comments each file may still have. `ion-core/test/comments.test.ts` fails if a file goes over its number, or under it without the baseline being lowered. A real exception means raising the number by hand, where review sees it.

## Consequences
- The reasons behind the code live in one place, and they can be read and searched without opening the code.
- A decision record goes stale if the code moves and nobody updates it. The `Where` list in each record is how you find what to check.
- Files with comments left in them are cleaned up over time with the `/delete-comment` skill.

## Where
- `ion-core/scripts/comments.ts`, `ion-core/test/comments.test.ts`, `comments-baseline.json`
- `.claude/skills/delete-comment/SKILL.md`
- `docs/development.md#comments`, `CLAUDE.md`
