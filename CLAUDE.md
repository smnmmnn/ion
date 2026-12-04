# Working on Ion

See [docs/development.md](docs/development.md) for checks, logs and how the docs are kept current.

## Think about the whole of Ion, not just the task

Ion is one experience across the Mac, the phone, coming back after being away, and restarts. A fix that makes one case work can make Ion worse somewhere else. Before you change how Ion behaves, read [docs/design-principles.md](docs/design-principles.md) and ask:

- Is this one case of something more general? Fix the general thing.
- Does the same problem show up elsewhere: on the phone, in the briefing, after a restart, during a call?
- Does the change make the user hear more, or need a screen?
- Does it fit how Ion already behaves, or add a special case?

If you learn something that should change how Ion behaves elsewhere, add a sentence or two to the principles page. Most fixes don't need an entry.

## No comments in code

Don't write code comments. They are allowed only as a rare exception, and the rules come first:

- Says what the code says → don't write it; make the names say it.
- A hack, workaround or TODO → fix it, or open a GitHub issue. Never leave an excuse in the source.
- A non-obvious decision (a why, a trade-off, an outside constraint) → say it in the commit message, where `git log` and `git blame` find it. If someone could "fix" it and break it, add a test that fails when they do.

`npm test` enforces this with a ratchet (`comments-baseline.json`): no file may gain comments. If you delete comments, run `npm run comments -- --update` in `ion-core`. To clean up existing comments, use `/delete-comment`. Details: [docs/development.md#comments](docs/development.md#comments).
