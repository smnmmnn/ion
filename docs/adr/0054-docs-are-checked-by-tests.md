# Docs coverage is checked by tests; the writing is checked elsewhere

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The README stays short and points into `docs/`, one page per topic, where the details live. Ion keeps gaining user-facing things (voice tools, settings, npm scripts, ion-ear settings), and it's easy to add one and forget to write it down.

## Decision
`docs.test.ts` fails when:
- something user-facing (a voice tool, a setting, an npm script, an ion-ear setting) is added without being documented in `docs/`,
- a link between the README and docs points to a file that doesn't exist,
- a docs page isn't linked from the README,
- the README grows past `README_MAX_LINES`.

It doesn't judge the writing. The docs workflow in `.github/workflows/docs.yml` does that.

## Consequences
- Adding a tool, setting or script means adding a line to the docs in the same change, or the tests fail.
- The tests only check that things are mentioned and linked, not that the text is right or clear.

## Where
- `ion-core/test/docs.test.ts`
- `.github/workflows/docs.yml`
