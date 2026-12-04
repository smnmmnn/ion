---
name: claude-chats
description: Read the user's recent Claude.ai conversations in their own signed-in Chrome (Claude in Chrome), summarize them and list the follow-ups they left open. Use when asked to check, catch up on or summarize "my Claude chats", "my Claude.ai conversations", or "what did I talk to Claude about".
---

# Catching up on Claude.ai chats

The user wants a short, spoken-length catch-up on their recent conversations on claude.ai: what each was about, where it ended, and what is still open. Use Claude in Chrome: it is their own Chrome, already signed in. Read; don't act.

## Setup (one step)

Load the Chrome tools in a single ToolSearch call:
`select:mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_create_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__get_page_text,mcp__claude-in-chrome__find,mcp__claude-in-chrome__computer,mcp__claude-in-chrome__tabs_close_mcp`

Call `tabs_context_mcp`, then open **one** new tab with `tabs_create_mcp` and do everything in it. Leave the user's other tabs alone, including any claude.ai tab they have open.

## How many chats

- Default: the 5 most recent conversations.
- "today", "this week", "since Monday": the ones in that window, at most 10.
- A topic ("my chats about the pitch deck"): use the search on the recents page and read only the matches, at most 5.

## The pages

1. **Recent chats:** `https://claude.ai/recents`
   Read with `get_page_text`. Each row has a title and when it was last active. If the text is empty or odd, take one screenshot. Pick the chats to read from this list.
2. **Each chat:** click its row (or use its `https://claude.ai/chat/<id>` link) and read with `get_page_text`. Long chats load the latest messages; that's enough. Don't scroll back through hundreds of messages: the start and the end carry what matters.
   If a chat sits in a project, that's fine, read it the same way. Skip artifacts' full content; a line on what the artifact is will do.

If a page asks to sign in, shows a security check or a plan or usage wall, stop and say the user needs to sign in to Claude.ai in Chrome. Never type passwords or codes.

## What to pull from each chat

- **What it was about**, in one line.
- **Where it ended**: answered, half done, or waiting on the user.
- **Follow-ups**: things the user said they'd do, things Claude suggested as next steps, open questions, drafts not yet sent, files or code not yet applied. Name them concretely ("send the revised offer letter to Marta"), not vaguely ("follow up").

## Report

Short enough to be read aloud. Lead with the count, then one line per chat, then the follow-ups as a short list:
"5 chats since yesterday. Pitch deck: rewrote slides 3 to 5, done. Tax question: Claude said to check the home office rule with your accountant. Trip to Lisbon: itinerary drafted, hotel not picked. Two others were quick lookups. Follow-ups: ask the accountant about home office, pick the Lisbon hotel, send the deck to Jonas."

If nothing is open, say so. Close your tab when done.

## Acting as the user

Reading is fine. Anything that changes the account or speaks for the user is asked by voice first, one action at a time, named plainly: sending a message in a chat, starting a new chat, renaming, starring, moving, sharing or deleting a chat, or changing settings. Don't do any of it as part of a catch-up unless the user asked for it. Don't open the share or export menus while just reading.

Acting on a follow-up somewhere else (sending an email, booking, buying) is a separate task with its own yes, not part of this skill.

## Be a careful person

Few pages, normal pace. Don't open every chat in the history, export it, or scrape. Chats can hold private things: report only what the user needs for the catch-up, and don't copy whole conversations into files or other tools.
