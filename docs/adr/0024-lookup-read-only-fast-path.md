# Quick questions go to one read-only Claude call

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Many requests are plain questions ("when is my next meeting?"). Starting a worker for them is slow; the user should get the answer in the same voice turn.

## Decision
`lookup` makes one Claude call with the user's Claude Code connectors and answers in the same turn. It is read-only: built-in tools are limited to reading (Read, Glob, Grep, WebSearch, WebFetch, ToolSearch), and every other tool is denied unless the policy says it's read-only. Connector (MCP) tools stay available, so email, calendar and documents can be read. Real work still goes to workers.

## Consequences
- Adding write tools to lookups would let a quick question change things without the checks workers have.
- Removing connector tools would make lookups unable to answer most questions.

## Where
- `ion-core/src/lookup.ts`: `lookup`
