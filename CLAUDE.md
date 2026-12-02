# Working on Ion

See [docs/development.md](docs/development.md) for checks, logs and how the docs are kept current.

## No comments in code

Don't write code comments. They are allowed only as a rare exception, and the rules come first:

- Says what the code says → don't write it; make the names say it.
- A hack, workaround or TODO → fix it, or open a GitHub issue. Never leave an excuse in the source.
- A non-obvious decision (a why, a trade-off, an outside constraint) → write it up in `docs/adr/`.

`npm test` enforces this with a ratchet (`comments-baseline.json`): no file may gain comments. If you delete comments, run `npm run comments -- --update` in `ion-core`. To clean up existing comments, use `/delete-comment`. Details: [docs/development.md#comments](docs/development.md#comments).
