# Working on Ion

Ion is a thin voice layer over tools. Keep it that way.

## Don't box in the voice model

- The voice prompt (`ion-core/src/realtime.ts`) is `IDENTITY`, written by hand by the user (who Ion is and how it works with them); a short `SYSTEM_MAP` of how Ion is built, with the names of connected services and installed skills; and one line on how ion-core's messages look. Don't edit `IDENTITY`. Don't add rules, banned phrases, examples or wording anywhere.
- The test for any fact in the prompt: does it decide which tool the model tries first? Then it may go in, preferably in that tool's description, in the map only if no single tool covers it. Facts a tool returns (time, tasks, decisions, models) stay out; the model fetches them.
- Tool descriptions say what a tool does, in a sentence. Tool results and ion-core's updates are facts. Neither tells the model what to say.
- When the voice model gets something wrong, don't patch the prompt. Catch it afterwards: add or adjust a check in `ion-core/eval/rules.ts`, and let Ion's review of its recorded conversations find it (`skills/ion-review`). The transcripts in `~/.ion/sessions` are the record.
- If the model lacked something, give it the missing fact or tool in code, not an instruction.
- Safety lives in code, never in the prompt: the yes-check (`heard.ts`), the risk policy (`policy.ts`), protected paths.

Start thin, see where it breaks, and only then add the smallest thing that fixes it.

## Practicalities

- Docs are in `docs/`, one page per topic (`docs/README.md`). Update the page when something user-facing changes.
- In `ion-core`: `npm test` and `npm run typecheck` must pass.
