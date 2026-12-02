# Saying a click needs full control is not refusing apps

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The `apps_refused` eval rule flags Ion saying it can't use desktop apps, because tasks can use installed apps. But computer use in tasks is look-only by default: a task can't click in an app unless the user switches on full control ("my controls"). So "I can't click in that app without full control" is a true answer, and it contains the same words the rule looks for.

## Decision
`checkTurns` skips `apps_refused` when the reply mentions clicking, full control or "my controls". A test pins this with a reply like "I can't click in that app without full control switched on."

## Consequences
- Dropping the exception would flag Ion for telling the truth about the click limit, and push its instructions toward overclaiming.
- A reply that refuses apps outright and also mentions clicking slips past the rule.

## Where
- `ion-core/eval/rules.ts`: `checkTurns`, `NO_APPS`
- `ion-core/test/apps.test.ts`: the `apps_refused` test
