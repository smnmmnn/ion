# The improvement loop

Tell Ion what it should do better, a skill it should have, or what bugged you. Ion writes it down, ranks it, and when you say so, has a worker build it on a separate branch. It checks the result itself, tells you when it's ready, and merges only when you say yes. Nothing is pushed.

Code: `ion-core/src/feedback.ts`. Tests: `ion-core/test/feedback.test.ts`. The list: `~/.ion/feedback.json`.

## Things you can say

- "Hey Ion, feedback: your task updates are way too long."
- "You should be able to book a table at a restaurant."
- "That was wrong, the lookup missed the Mia email. Happens a lot."
- "From now on, always answer in German." (a preference: saved to memory, nothing to build)
- "Build it." · "How's the shorter updates change going?" · "What's on the improvement list?"
- "Merge it." · "Park the restaurant one." · "Drop the German one." · "The lookup fix is actually urgent."
- "Just fix small stuff yourself." · "Stop changing yourself."

Items have ids (f1, f2, …), but Ion never says them. It names items by their summary, and the tools match your words against summaries.

## What gets written down

The voice model fills in this record with `give_feedback`:

| Field | What goes in it |
|---|---|
| `what` | Your words, close to how you said them, including any example ("like when you read out the whole path") |
| `summary` | One short line Ion can say: "shorter task updates" |
| `kind` | `bug`, `improvement`, `skill`, `preference` or `praise`. Decides what happens next |
| `area` | `voice`, `tasks`, `lookup`, `memory`, `decisions`, `ear`, `skills` or `other` |
| `impact` | 1 nice to have · 2 noticeably better · 3 blocks you or annoys you daily |
| `frequency` | 1 rarely · 2 weekly · 3 most conversations |
| `urgency` | 1 whenever (the default) · 2 this week · 3 today |
| `effort` | Ion's guess: 1 small tweak · 2 a few files · 3 a new part |
| `touches_safety` | Whether it changes what Ion may do without asking. Also set when your words mention permissions, asking, pushing, sending, deleting, money or secrets |

Missing ratings default to the middle. Ion asks at most one follow-up question, and only when it's unclear what should change. Then it says what it wrote down and the priority: "Logged: shorter task updates, priority two. Build it now?" (template `feedbackLogged` in `src/phrasing.ts`).

## What happens to each kind

- **preference:** saved to `~/.ion/memory.md` straight away. It applies from the next conversation.
- **praise:** written down. Useful later as "keep doing this".
- **bug, improvement, skill:** scored and proposed. Built when you say so.

A skill becomes either:
- a Claude Code skill at `skills/<name>/SKILL.md` in the Ion repo, installed into `~/.claude/skills/` when merged, so every worker can use it, or
- a new voice tool in `ion-core/src/tools.ts`, with a test.

You don't have to think of skills yourself. When you ask for something you've asked for before, Ion offers to make it a skill. A [review](self-review.md) of your conversations can also suggest one.

## Priority

```
score = 2 × impact + frequency + urgency − effort   (+1 for bugs)     from 1 to 12
P1  9 or more   do now
P2  6 to 8      this week
P3  5 or less   later
```

Impact counts double, because one daily annoyance matters more than several nice-to-haves. Effort is subtracted, so quick wins rise. "What's on the list?" reads the top five open items. "The lookup fix is urgent" changes the ratings (`act_on_feedback` with `rerate`).

## From idea to merged

```
           give_feedback
                │
   preference/praise ──► noted
                │
             proposed ──park──► parked        discard ──► declined (branch deleted)
                │ "build it" (or auto_small)
             queued  (another build is running; best score goes next)
                │
             building   worker in ~/.ion/worktrees/fN on branch ion-improve/fN
                │
             verifying  ion-core checks: commits exist, npm test + typecheck pass, protected files touched?
              │      │
          failed    ready ──"merge it" + yes──► merged  (local merge into main or ION_BASE_BRANCH, skills installed)
```

Ion tells you about each step that needs you:
- **now:** a build failed, or its tests fail.
- **soon:** it's built and tested ("want me to merge it?"), it was cancelled, or it made no change.
- Ask with `feedback_status` any time.

Before a merge, Ion names the improvement and says in one sentence what it changes for you, then waits for your own clear yes (see [Safety](safety.md#answering-a-question)). After a merge, ion-core reloads by itself once the conversation ends and no task is running, so there's nothing to restart; Ion doesn't start a task for it. For ion-ear changes, run `./ion` on screen to rebuild the app.

If an improvement reaches `main` some other way (merged on screen, by a task, or fixed by hand in a commit whose subject starts with its id, like `f23: …`), Ion marks it merged the next time it reads the list, and when it starts.

## How much Ion does by itself

`set_improve_mode` sets it. It's saved in `feedback.json`.

| Mode | Builds | Merges |
|---|---|---|
| `off` | never; feedback is only written down | — |
| `ask` (default) | when you say "build it" | after your yes |
| `auto_small` | straight away if effort is 1, priority is P1 or P2, and it doesn't touch safety. Others wait for you | after your yes |

## Ion's own findings

Some items are marked as Ion's own (`source: "self"`), with evidence such as which conversation and how often. They come from two places, both described in [Self-review](self-review.md): the alarm after a conversation where voice replies kept failing, and the review you run, for the findings you pick. They follow the same steps, with three differences:
- They're never built without your "build it", in any mode.
- Seen again while open, they gain evidence instead of becoming a new item. After three times, frequency becomes 3.
- Parked or dropped, they're never raised again. Merged and seen again, they're filed again as "…, again".

`feedback_status` marks them with `found_by`, and Ion presents them as its own findings.

## Guardrails

**Scope**
- Builds happen only in a fresh git worktree of the Ion repo, made from `main`. Your working copy isn't touched until you say "merge".
- The worker is told to make the smallest change: no refactors, no new dependencies without saying so, and a test for code changes. If the item is too big or unclear, it does the smallest useful part and says what's left.
- One build at a time. Each build has a spending limit (`ION_IMPROVE_BUDGET_USD`, default $3).

**Safety**
- Nothing is pushed. A merge is a local `git merge --no-ff`, and only when the repo is on `main`.
- Uncommitted changes in the repo don't block a voice merge. Ion sets them aside in a named stash, merges, and puts them back. If they don't go back cleanly, the stash keeps its name so you can restore it yourself.
- Merging and discarding need a spoken yes, every time, in every mode. ion-core checks your actual words, not only the voice model's say-so.
- Protected files (`policy.ts`, `feedback.ts`, `workers.ts`, `.env`, `.gitignore`): any edit by the build worker becomes a spoken question, even in autonomous mode. After the build, ion-core also compares the branch with `main`. If a protected file changed in any way, even through a shell command the per-edit check can't see, the build can only be reviewed and merged on screen, never by voice.
- Builds run at `balanced` autonomy at most, or `careful` if that's your setting. Pushing, sending, deleting, and edits outside the worktree always ask.
- Items that touch safety (permissions, autonomy, sending, spending, deleting, secrets) are never built automatically.
- ion-core runs the tests itself. A worker saying "tests pass" isn't enough.

## On screen

- `npm run feedback` in `ion-core`: the list with scores and status.
- `GET /feedback` (with the token): everything, as JSON.
- `~/.ion/core.log.jsonl`: `feedback.added`, `feedback.status`, `feedback.mode`, `permission.protected`.
- The eval rule `false_feedback_promise` flags Ion saying "I'll do better" without writing it down.

## Known limits

- The effort and safety ratings are the voice model's guess. Re-rate by voice if they're off.
- The loop can't test ion-ear (Swift) changes. The worker is told to keep them small, and the merge note says to rebuild the app.
- To undo a merge, give new feedback, or run `git revert` yourself.
