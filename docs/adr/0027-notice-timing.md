# Updates wait for a gap, and quiet time counts from the last word

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion speaks updates (task results, decisions, failures) into a conversation that may already be going on. Speaking too early cuts the user off. Waiting too long means results are never heard. Early versions only counted quiet time after the conversation window had closed, so "soon" updates waited out whole conversations: one took 7 minutes and two were never spoken. Later, "now" updates cut in while the user was still explaining (f27). On 2 Dec three task results waited five minutes in a lively conversation, and the user asked why Ion hadn't told them.

## Decision
Each update has a priority:
- **now** (decisions, failures): spoken at the next short gap, even mid-conversation. With the window closed, right away. With it open, only once nobody has talked for `gapMs`, so a pause between the user's sentences, or the moment before Ion answers, is not taken as a gap.
- **soon** (task done): spoken in a real lull, `lullMs` of quiet. If it has waited `soonMaxWaitMs` and no lull came, it takes the next short gap instead.
- **digest**: never interrupts; held until the user asks "what's new?".

Quiet time is measured from the last moment anyone was speaking (`lastBusyAt`), whether or not the window is open. Nothing is spoken while someone is talking or Ion is answering.

Right after sending an update, Attention assumes the ear is now speaking (`agent_speaking`) and marks that moment as busy. The ear reports its real state a moment later. This stops a second update from going out in the same tick.

## Consequences
- Counting quiet only after the window closes brings back the "never told" problem.
- Treating every short pause as a gap brings back updates that talk over the user.
- Dropping the overdue rule for "soon" lets results sit unspoken in long conversations.
- Without the optimistic `agent_speaking`, two updates can go out back to back.

## Where
- `ion-core/src/attention.ts`: `Priority`, `Attention.lastBusyAt`, `Attention.tick`
- `ion-core/src/config.ts`: `config.lullMs`, `config.gapMs`, `config.soonMaxWaitMs`
