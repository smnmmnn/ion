# The skills registry only recommends; installing needs a spoken yes

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion can suggest skills for things it can't do yet. The registry (`registry.json`) lists skills, what each lets a task do, and how it's installed. The manifest lives in a separate skills repo; `skills/registry.json` in this repo is the seed copy (see docs/skills.md). Some skills can act as the user or read private data.

## Decision
- skills.ts only reads the registry and recommends. Installing a skill is a separate step that always needs the user's spoken yes, and a skill's own steps still go through the permission policy.
- Each permission has an access level: `read` (looks only), `act` (sends, posts, creates or changes something), `sensitive` (reads private data: messages, money, health).
- A skill whose strongest access is `act` or `sensitive` needs a clear yes to install and use (`needsYes`).
- `recommendSkills` only suggests skills that aren't installed and whose trigger or capability matches the request. Read-only skills come first. It never installs anything.

## Consequences
- Installing from the recommender would let a skill that acts as the user arrive without a yes.
- Changing the access ranking changes which skills are offered first.

## Where
- `ion-core/src/skills.ts`: `ACCESS`, `Recommendation`, `strongestAccess`, `recommendSkills`
