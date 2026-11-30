# Ion improvement loop

Tell Ion by voice what it should do better, which skills it should gain, or what bugged you. Ion stores it, ranks it, builds it on a separate branch with a worker, checks the result itself, tells you when it's ready, and merges only when you say yes. Nothing is pushed.

Code: `ion-core/src/feedback.ts`. Tests: `ion-core/test/feedback.test.ts`. State: `~/.ion/feedback.json`.

## 1. Intake (voice-first)

You just talk. The voice model fills in this record with the `give_feedback` tool:

| Field | Filled from | Notes |
|---|---|---|
| `what` | your words, close to verbatim | Includes any example you gave ("like when you read out the whole path") |
| `summary` | one speakable line | "shorter task updates" |
| `kind` | `bug` · `improvement` · `skill` · `preference` · `praise` | Decides the route (below) |
| `area` | `voice` · `tasks` · `lookup` · `memory` · `decisions` · `ear` · `skills` · `other` | |
| `impact` | 1 nice to have · 2 noticeably better · 3 blocks you or annoys you daily | |
| `frequency` | 1 rarely · 2 weekly · 3 most conversations | |
| `urgency` | 1 whenever · 2 this week · 3 today | Defaults to 1 |
| `effort` | Ion's estimate: 1 small tweak · 2 a few files · 3 new component | |
| `touches_safety` | true if it changes what Ion may do without asking | Also set automatically when the words mention permissions, asking, pushing, sending, deleting, money, secrets |

Missing ratings default to the middle. Ion asks **at most one** follow-up question, and only when it's unclear what should change. Then it reads back what it logged and the priority, never the id: "Logged: shorter task updates, priority two. Build it now?" (template `feedbackLogged` in `src/phrasing.ts`).

Things you can say:
- "Hey Ion, feedback: your task updates are way too long."
- "You should be able to book a table at a restaurant."
- "That was wrong, the lookup missed the Mia email. Happens a lot."
- "From now on, always answer in German." *(preference → memory, no build)*
- "Build it." · "How's the shorter updates change going?" · "What's on the improvement list?"
- "Merge it." · "Park the restaurant one." · "Drop the German one." · "The lookup fix is actually urgent."

Ids (f1, f2, …) are internal. Ion names items by their summary, and the tools match your words against summaries.
- "Just fix small stuff yourself." · "Stop changing yourself."

### Found by Ion itself

After each conversation, the self-review (`ion-core/src/retro.ts`, see the README's Self-review section) files what it found as items with `source: "self"` and an `evidence` list: which conversation, how often, and an eval case for speech problems. They go through the same rubric and workflow, with three differences:
- Never auto-built, in any mode: Ion proposes, the user decides.
- Seen again while open: the evidence grows instead of a new item; after three sightings, frequency becomes 3.
- Parked or declined: never raised again. Merged and seen again: filed anew as "…, again".

`feedback_status` marks them `found_by`, and the voice model presents them as its own findings.

## 2. Routing

| Kind | What happens |
|---|---|
| `preference` | Saved to `~/.ion/memory.md` straight away, applies from the next conversation. Status `noted`. |
| `praise` | Logged, status `noted`. Useful later as "keep doing this" evidence. |
| `bug`, `improvement`, `skill` | Scored and `proposed`. Built when you say so, or automatically if small and safe in `auto_small` mode. |

A **skill** becomes one of:
- a Claude Code skill at `skills/<name>/SKILL.md` in the Ion repo, installed into `~/.claude/skills/` on merge, so every worker can use it; or
- a new voice tool in `ion-core/src/tools.ts`, with a test.

## 3. Prioritisation rubric

```
score = 2 × impact + frequency + urgency − effort   (+1 for bugs)     range 1–12
P1  ≥ 9   do now
P2  6–8   this week
P3  ≤ 5   backlog
```

Impact counts double because one daily annoyance outweighs several nice-to-haves. Effort is subtracted so quick wins rise. "What's on the list" reads the top five open items by score. "f5 is urgent" re-rates it (`act_on_feedback rerate`).

## 4. Workflow and status

```
           give_feedback
                │
   preference/praise ──► noted
                │
             proposed ──park──► parked        discard ──► declined (branch deleted)
                │ "build it" (or auto_small)
             queued  (if another build is running; starts next, best score first)
                │
             building   worker in ~/.ion/worktrees/fN on branch ion-improve/fN
                │
             verifying  ion-core checks: commits exist, npm test + typecheck pass, protected files touched?
              │      │
          failed    ready ──"merge fN" + yes──► merged  (local merge into main, skills installed)
```

You hear about every step that needs you, through the usual attention manager:
- **now:** a build failed, or its tests fail on the branch.
- **soon:** built and tested, "want me to merge it?"; cancelled; no change made.
- `feedback_status` any time.

After a merge, Ion says what's needed: restart ion-core for core changes, rebuild the app for ion-ear changes, nothing for instructions-only changes on the next conversation.

## 5. Guardrails

**Scope**
- Builds run only inside a fresh git worktree of the Ion repo, made from `main`. Your working copy is never switched or touched until you say "merge".
- The worker brief demands the smallest change, no refactors, no new dependencies without saying so, and a test for code changes. Too big or unclear means: do the smallest useful part and say what's left.
- One build at a time. Each build has a spending cap (`ION_IMPROVE_BUDGET_USD`, default $3).

**Safety**
- Never pushes. Merge is a local `git merge --no-ff`, and only when the repo is on `main` with no uncommitted changes.
- Merge and discard need a spoken yes (`user_confirmed`), every time, in every mode.
- Protected files (`policy.ts`, `feedback.ts`, `workers.ts`, `.env`, `.gitignore`): any edit by the build worker becomes a spoken decision, even in autonomous mode. After the build, ion-core also diffs the branch: if a protected file changed in any way (including through a shell command, which the per-edit check can't see), the build can only be reviewed and merged on screen, never by voice.
- Builds run at most `balanced` autonomy, or `careful` if that's your global setting. Pushing, sending, deleting and edits outside the worktree always ask.
- Items that touch safety (permissions, autonomy, sending, spending, deleting, secrets) are never auto-built.
- ion-core runs the tests itself. A worker saying "tests pass" isn't enough.

**Autonomy levels for the loop** (`set_improve_mode`, saved in `feedback.json`)

| Mode | Builds | Merges |
|---|---|---|
| `off` | never; feedback is only logged | — |
| `ask` (default) | when you say "build it" | after your yes |
| `auto_small` | straight away if effort 1, P1/P2 and not safety-related; others wait for you | after your yes |

## 6. Checking it on screen

- `npm run feedback` in `ion-core`: the list with scores and status.
- `GET /feedback` (with the token): the full JSON.
- `~/.ion/core.log.jsonl`: `feedback.added`, `feedback.status`, `feedback.mode`, `permission.protected`.
- Eval rule `false_feedback_promise`: flags Ion saying "I'll do better" without recording it.

## Known limits

- The effort and safety ratings are the voice model's guess; re-rate by voice if they're off.
- ion-ear (Swift) changes can't be tested by the loop; the worker is told to keep them minimal and the merge note says to rebuild.
- A merged code change needs an ion-core restart (Phase 1's launchd setup would make that automatic).
- Undoing a merge is a new feedback item, or `git revert` on screen.
