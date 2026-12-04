# Recall: remembering by looking it up

A design note (not built). Ion should remember everything the user ever told it, and everything it ever did, better than a person could. It should do that without a memory system: no fact files, no summaries kept "just in case", no model deciding ahead of time what is worth keeping. Ion keeps the raw record and searches it when a question comes.

## Why lookup, not memory

The MemoryTax study ([arXiv 2610.29823](https://arxiv.org/abs/2610.29823), Oct 2026) compared two ways of remembering a long conversation: memory systems that pick facts out ahead of time (Mem0, Zep), and agents that keep the whole history and search it when asked. With a strong model, search won. It was more accurate (99% against 95%) and cheaper, because a memory store costs money to build before anyone asks anything. Two more findings matter here:

- **A memory is only as good as the model that wrote it.** A fact dropped while summarising can't be found again, however good the reader is. A raw record loses nothing.
- **Search needs a capable reader.** With a weak model, the search agents scored under 30%. The search tool has to be easy to use and fast, or the reader has to be strong.

The study is small (one conversation, 152 questions, one run each), so Ion should check the result on its own data ([Measuring it](#measuring-it)). But it matches what Ion already learned: the memory file was taken out on 2 Dec (commit 6ee47fb), and nothing has replaced it.

It also fits the [positioning](../MANIFESTO.md): the user never sees a screen, so the record is the only place their work exists. "Remember this" shouldn't create something to manage. It should already be true.

## What Ion has today

**The record already exists, and nothing is thrown away:**

| What | Where | Size now |
|---|---|---|
| Every conversation: the user's words (`said.user`), Ion's words (`said.assistant`), tool calls and results, updates delivered | `~/.ion/sessions/*.jsonl`, one file per conversation | 112 files, 3.6 MB since 27 Nov |
| Every task: title, instructions, spoken summary, full result | `~/.ion/tasks.json` | 143 tasks |
| Each task's full working session | `~/.claude/projects/<folder>/<sessionId>.jsonl`, found by the task's `sessionId` | large (all Claude Code sessions together: 1 GB) |
| The user's Claude memory: `CLAUDE.md` and each project's `memory/*.md` | `~/.claude` | a few files |
| What the user typed into Claude Code, one line per prompt | `~/.claude/history.jsonl` | 1,757 prompts |
| Every Claude Code session, the user's own and Ion's tasks | `~/.claude/projects/<folder>/*.jsonl` | about 400 sessions; a search across all of them takes under half a second |
| The user's own services: mail, calendar, meeting transcripts, Notes, Drive | through connectors | outside Ion |

**What reads it:** almost nothing, for the user's sake.

- `lookup` ([lookup.ts](../../ion-core/src/lookup.ts)) sends the agent to `sessions/` only for questions about Ion itself. "What did I say about the pitch on Tuesday?" doesn't lead it to the conversations, so it searches mail and Drive instead.
- `lookup` runs Haiku with a 25 s cap. Over the last 50 lookups the median was 11.5 s and the slowest 10% took more than 21.7 s. That is long for a question asked out loud.
- The voice model gets a small hand-made memory: the last 6 finished tasks, each summary cut to 160 characters (`sessionUpdate` in [realtime.ts](../../ion-core/src/realtime.ts)).
- The welcome-back briefing reads the user's last words before they left ([attention.ts](../../ion-core/src/attention.ts)). This is already lookup, not memory.
- The self-review reads past sessions ([retro.ts](../../ion-core/src/retro.ts)). Also lookup.

**Leftovers from the old memory:** the voice instructions gave "Saved: your sister is Ana." as an example of a good answer, though nothing saved anything. Fixed in step 1.

## The design

### 1. One record

The record is what already exists: conversations, tasks, task sessions. Nothing new gets stored. Two rules:

- **Never shorten what's kept.** Summaries are fine as a quick view (the task list, the welcome-back briefing), but the full text stays, and anything that matters is answered from it.
- **"Remember this" saves nothing extra.** The user's words are in the record as soon as they're said. Ion says it back in a few words ("Ana, your sister. Got it."). The point of saying it back is that Ion's own words are written down exactly, while the user's words go through the transcriber and names can come out wrong. So the correct spelling ends up in the record too.

### 2. Three ways to recall, fastest first

| | What it is | Who reads | Time | For |
|---|---|---|---|---|
| **recall** | The `recall` voice tool: ion-core searches the record itself, with no model in between, and returns the best few passages with their date | the voice model | well under a second | "What did I say about Magnus?", "What was the name of that café?", "What did we decide on the pitch?" |
| **lookup** | As now, plus the record, through the same search exposed to the agent as a tool | Haiku | seconds | questions that also need mail, calendar or meetings: "What did Mia say, and did I answer?" |
| **recall, deep** | A read-only Claude Code task that reads as much of the record as it needs; what `recall` does with deep true, or when nothing matches | Claude Code | minutes | "Pull together everything I said about the pitch this month", "Do the LinkedIn report the way we did it last week" |

**How recall works:**

- ion-core keeps a search index in memory. At start it reads every session file and `tasks.json`. After that, each new log line is added as it's written (`log()` in [log.ts](../../ion-core/src/log.ts)). At today's rate (3.6 MB a week), a year of conversations reads in about a second.
- What's indexed: the user's words, Ion's words, updates delivered, `lookup` questions and answers, and each task's title, instructions, summary and result. Not indexed: timing and latency events, which are most of the log lines.
- Search is keyword ranking (BM25) with a date range. Results come back in groups: the matching turn plus two turns either side, with the day and time ("Tue 2 Dec, 10:33") and a reference to the conversation or task. At most about 1,500 tokens, so the voice model reads them fast.
- Arguments: `query`, optional `since` and `until`, optional `who` (user, Ion, any). The voice model can call it twice with different words when the first search misses.
- Task sessions (the 1 GB) aren't in the index. A task's summary and result are, and when those aren't enough, `lookup` or a task opens the session by its `sessionId`.
- If recall finds nothing that answers, the voice model goes on to `lookup`, as for any question it can't answer. It never guesses.

The study's numbers back the order: plain keyword search with a strong reader answered 90% of questions, and a capable agent searching the raw record got to 99%. Recall is the fast first try. Lookup and tasks are how Ion gets the rest.

### 3. Answers say when and where

Every recalled answer is tied to a moment: "On Tuesday you said…", "In the LinkedIn task on 1 Dec…". This is what makes recall feel better than human memory: it's exact, dated and checkable. When the record has two answers, the newest one counts, and Ion says the earlier one changed if that matters ("You first said Friday, then moved it to Monday").

## What converges

Places where Ion now keeps something by hand, or passes things around, that the record can do instead:

1. **The "Saved: your sister is Ana." example** ([realtime.ts](../../ion-core/src/realtime.ts) INSTRUCTIONS). Replace it with the say-it-back answer from section 1, and add one rule: "Remember X" needs no tool, because the record keeps it.
2. **Lookup's "Where things live"** ([lookup.ts](../../ion-core/src/lookup.ts) LOOKUP_PROMPT). Point it at the record for any question about the past, not only questions about Ion, and give it the search tool next to Read and Grep (an in-process MCP server, like `notesServer`).
3. **The last-6-tasks list** (`sessionUpdate` in [realtime.ts](../../ion-core/src/realtime.ts)). Keep it as a quick view: it's small and written by a strong model. Add that anything older or more detailed is one `recall` away, so the voice model doesn't treat the list as everything it knows.
4. **Tasks can't hear the conversation.** `dispatch_task` tells the voice model to copy into the instructions, word for word, everything the worker needs, and things go missing. Keep that, but also give each task the conversation it was started from (the session file and the time). The worker can read the exact words when the instructions are thin.
5. **"Make it a skill" for repeat requests.** The voice instructions offer to write a skill when the user asks for the same thing again. A skill is a hand-written memory file. For the user's own repeats, look up the last time instead: find the earlier task and either `message_task` it or start a new task pointed at the earlier task's session ("do it the way t112 did"). Keep skills for procedures that ship with Ion or that other people use (the [registry](../skills.md)).
6. **Retro and welcome-back** already read the record. They can use the shared index instead of reading files their own way. No change for the user.

What stays as it is: `feedback.json`, `retro.json`, `updates.json`, `settings.json`. They are working state (a queue, a to-do list, settings), not memory.

## Open decisions

- **Redaction.** `ION_LOG_REDACT` is on by default. Email addresses become `[email]` and the home folder becomes `~` before anything is written. Good for logs that leave the Mac, bad for recall: "what was Mia's address?" can't be answered from the record. Proposal: keep the record whole on the Mac, and redact when something leaves it (eval cases, shared transcripts, the [open-source](../open-source.md) checklist). This is the user's call.
- **Forgetting.** With no memory file, there's nothing to edit when the user says "forget that". It needs a real delete: remove the passages from the session files and the index, and log that something was removed without saying what. Not needed for a first version, but needed before anyone else uses Ion.
- **Meaning, not just words.** Keyword search misses "the café" when the user said "that coffee place on Torstraße". Add meaning-based search (embeddings) only if the measurements below show misses that a second search with other words doesn't fix.

## Measuring it

Use the study's method on Ion's own conversations, as an [eval](../evals.md):

- Take about 50 facts the user said in past conversations: names, decisions, dates, preferences, things they thought out loud. Write a question for each, asked as if days later.
- Run each through recall alone, recall plus the voice model, lookup with Haiku, and lookup with a stronger model.
- Score whether it's right, how long the user waits, and what it costs.

This settles whether Haiku is strong enough to drive the search and how often recall alone is enough. Run it again when the lookup model or the index changes.

## Build order

1. **Point at the record.** Built: lookup searches past conversations and tasks for questions about the past, the voice model sends those questions to lookup, and "remember X" is said back instead of saved. This answers "what did I say about…", at today's lookup speed.
1b. **Claude memory and history, and the `recall` tool.** Built: one map of the record (`recordMap` in `ion-core/src/record.ts`) that both lookup and tasks use, covering the Claude memory files, `history.jsonl` and every Claude Code session. When lookup comes up short, the voice model starts `recall` straight away: a read-only task (no shell, edits or browser, $2 cap) that goes through all of it and reports the answer.
2. **The recall index.** Built (`ion-core/src/recall.ts`): BM25 over Ion's conversations, updates, lookups and tasks, the Claude memory files and `history.jsonl`, in memory. On real data it builds in about 150 ms (4,300 entries) and answers in 1 to 3 ms. `recall` answers from it and goes deep only when asked or when nothing matches. A date range also lists that period's tasks. The same search is `search_record` for lookup and for the deep task: lookup questions about the past went from 8 to 19 s and several searches to about 6 s and one. Secrets pasted into Claude Code (tokens, keys, passwords in URLs) are replaced with `[secret]` on the way out.
3. **The recall eval**, before deciding the lookup model and whether to add embeddings.
4. **Converge:** tasks get their conversation, repeat requests look up the last time, and the voice model is told about recall next to the recent-tasks list.
5. **Forgetting and redaction**, once those decisions are made.

When it's built, write the rule up as a decision record: Ion keeps no designed memory and recalls from the record.
