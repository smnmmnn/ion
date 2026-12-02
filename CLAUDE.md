# Working on Ion

Ion is a thin voice layer over tools. Keep it that way.

## Don't box in the voice model

- The voice prompt is `IDENTITY` in `ion-core/src/realtime.ts`, written by hand by the user (who Ion is and how it works with them), plus one line on how ion-core's messages look. Don't edit `IDENTITY`, and don't add rules, banned phrases, examples, wording or preloaded context to the prompt. The model fetches what it needs through its tools.
- Tool descriptions say what a tool does, in a sentence. Tool results and ion-core's updates are facts. Neither tells the model what to say.
- When the voice model gets something wrong, don't patch the prompt. Catch it afterwards: add or adjust a check in `ion-core/eval/rules.ts`, and let Ion's review of its recorded conversations find it (`skills/ion-review`). The transcripts in `~/.ion/sessions` are the record.
- If the model lacked something, give it the missing fact or tool in code, not an instruction.
- Safety lives in code, never in the prompt: the yes-check (`heard.ts`), the risk policy (`policy.ts`), protected paths.

Start thin, see where it breaks, and only then add the smallest thing that fixes it.

## Practicalities

- Docs are in `docs/`, one page per topic (`docs/README.md`). Update the page when something user-facing changes.
- In `ion-core`: `npm test` and `npm run typecheck` must pass.
