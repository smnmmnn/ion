---
name: delete-comment
description: Remove code comments from Ion, the whole repo or a given file or folder. Sort each comment as tautology, stale, excuse or decision record. Delete tautologies and stale ones. Open a GitHub issue for each excuse, then delete it. Put decision records in the commit message, or a test where breaking them would go unnoticed. Lower the comment ratchet at the end. Use when asked to /delete-comment, clean up comments, or bring a file under the no-comments rule.
argument-hint: "[path ...]  (default: the whole repo)"
---

# Deleting comments

Ion's code has no comments. They are allowed only as rare exceptions (see `docs/development.md#comments`). A ratchet enforces this: `comments-baseline.json` holds how many comments each file may still have, and `ion-core/test/comments.test.ts` fails if a file goes over its number. This skill brings a file's count down, ideally to zero, without losing anything worth keeping.

Run commands from `ion-core/`. `npm run comments -- --list <path> [...]` lists comments as `file:line: text`. Paths are from the repo root, and leaving them out lists everything. `--stats` prints totals.

## 1. Scope

- Use the paths in the arguments, or every file in the baseline if there are none.
- Skip files with uncommitted changes you didn't make (`git status --short`). Someone is working there. Say which ones you skipped.
- Work on a branch, not `main`.
- If there are more than about 150 comments, split the files into groups and give each group to its own subagent, with this file as the brief. Each subagent edits only its own files.

## 2. Sort every comment into one category

Read the code around each comment, not just the comment. Check what it says against the code as it is now. `git log -S'<text>'` shows where a comment came from.

| Category | What it is | Action |
|---|---|---|
| **Tautology** | Says what the code, names or types already say: JSDoc on a well-named function, section banners, `// MARK:`, "start the server" | Delete |
| **Stale** | No longer true, names things that are gone, or is history ("added after…", "(f29)", "(2 Dec)") that tells you nothing now | Delete |
| **Excuse** | Admits a hack, workaround, known limit, TODO/FIXME, "for now", "good enough", "ideally we'd…" | Delete, and open a GitHub issue |
| **Decision record** | A non-obvious why: a trade-off, an outside constraint (API or OS quirk, protocol, safety rule) that someone would otherwise "fix" and break | Delete, and say it in the commit message |

Be strict about decision records. A comment that explains *what* the code does is not one. If the code is hard to follow without it, that's a reason for an issue about naming or structure, not for a decision record.

## 3. Edit

- Remove only comments. Don't change code, names, strings or behaviour in the same pass.
- For an own-line comment, delete the whole line. Don't leave double blank lines or a blank line right after `{`. For a trailing comment, delete the comment and the space before it.
- `//` or `#` inside a string, template literal, regex, heredoc or prompt text is not a comment.
- Leave tooling lines alone: shebangs, `// swift-tools-version`, `// @ts-expect-error`. The scanner doesn't count them anyway.

## 4. Excuses → GitHub issues

Write one issue per underlying hack, and merge comments that describe the same one. Show the user the list of titles first, then file them:

```bash
gh label create comment-excuse --color fbca04 --description "Hack found in a code comment; fix the code" --force
gh issue create --label comment-excuse --title "<what to fix>" --body-file <file>
```

In the body, say in plain words what's hacky, why it matters, how a proper fix would look, and where it is (file and function, not a line number). Quote the original comment at the end.

## 5. Decision records → commit message and tests

- Say each decision in the commit message that deletes its comment: what it is, why, and where (file and function). One short paragraph per decision; fold related comments together. `git blame` on the code leads there.
- If someone could "fix" it and nothing would fail, add a test that fails when they do. A test is better than prose.
- If it's about how Ion behaves for the user and changes how it should behave elsewhere, add a sentence to `docs/design-principles.md`. Most won't.
- `docs/adr/` is an archive. Don't add records there.
- Write plainly: short sentences, everyday words.

## 6. Lock it in and check

```bash
cd ion-core
npm run comments -- --update   # lower the baseline to what's left
npm run typecheck
npm test
```

For Swift files, also run `cd ion-ear && swift build`. For shell scripts, run `bash -n <file>`.

## 7. Report

Give the counts per category, the lines removed (`git diff --shortstat`), the decisions recorded and tests added, links to the issues filed, and the files skipped and why.
