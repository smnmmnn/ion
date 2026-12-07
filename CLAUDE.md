# Working on Ion

Read the README first. It is the whole design.

- Keep it thin. Before adding a rule, a tool or a setting, ask whether the model could decide it instead. Code is for the guarantees in the README and nothing else.
- A guarantee gets a test. If you change `board.ts`, `ear.ts` or `threads.ts`, the tests in `ion-core/test` say what must stay true.
- No comments in code. A reason goes in the commit message.
- Each file should be readable in one sitting. If one grows past about 250 lines, something belongs elsewhere or nowhere.
- `ion-ear` can only be built and tried on a Mac.

Checks: `cd ion-core && npm run typecheck && npm test`.
