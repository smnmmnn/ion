# Working on Ion

Ion is a thin voice layer over tools. Keep it that way.

## Don't box in the voice model

- The voice prompt (`INSTRUCTIONS` in `ion-core/src/realtime.ts`) says who Ion is and where it is, nothing about how to behave. Don't add rules, banned phrases, examples or wording to it.
- Tool descriptions say what a tool does, in a sentence. Tool results and ion-core's updates are facts. Neither tells the model what to say.
- When the voice model gets something wrong, don't patch the prompt. Catch it afterwards: add or adjust a check in `ion-core/eval/rules.ts`, and let Ion's review of its recorded conversations find it (`skills/ion-review`). The transcripts in `~/.ion/sessions` are the record.
- If the model lacked something, give it the missing fact or tool in code, not an instruction.
- Safety lives in code, never in the prompt: the yes-check (`heard.ts`), the risk policy (`policy.ts`), protected paths.

Start thin, see where it breaks, and only then add the smallest thing that fixes it.

## Practicalities

- Docs are in `docs/`, one page per topic (`docs/README.md`). Update the page when something user-facing changes.
- In `ion-core`: `npm test` and `npm run typecheck` must pass.
