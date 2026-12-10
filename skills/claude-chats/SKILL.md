---
name: claude-chats
description: Find, open, search and summarize the user's Claude chats on claude.ai in their own signed-in Chrome (Claude in Chrome), including chats from the Claude app on the Mac or phone, and list the follow-ups they left open. Use when asked about "my Claude chats", "my latest Claude conversation", "the Claude chat about payroll", "open that Claude chat", or "what did I talk to Claude about".
---

# Claude.ai chats

The user's chats with Claude, whether started on claude.ai, in the Claude app on the Mac or on the phone, live only on claude.ai. Read them there, in the user's own Chrome, which is already signed in. Read; don't act.

## Go straight to claude.ai

None of these hold the chats, so don't spend time on them:

- **Claude Docs** can only open a doc from its link. It can't list or search chats.
- **The Claude app** keeps no copy of the chats on the Mac, has no scripting, and can't be brought to the front without Accessibility access.
- **`~/.claude/projects`** holds Claude Code sessions, not claude.ai chats. If the user means work in Claude Code or another agent, that's the recall skill.
- **Connectors** have no chat history.

Only Claude Code has Claude in Chrome. If you are another agent and its tools aren't there, don't try another browser or ask the user to sign in: hand the whole request to Claude on Ion's board, `start "<the request, in full>" --to claude`, and end with one line saying Claude is on it. Ion tells the user Claude's answer.

## Setup (one step)

Load the Chrome tools in a single ToolSearch call:
`select:mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_create_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__get_page_text,mcp__claude-in-chrome__find,mcp__claude-in-chrome__computer,mcp__claude-in-chrome__tabs_close_mcp`

Call `tabs_context_mcp`, then open **one** new tab with `tabs_create_mcp` and do everything in it. Leave the user's other tabs alone, including any claude.ai tab they have open.

## What was asked

- **The latest chat** ("my last Claude conversation"): the top row of the recents list.
- **One chat by name or topic** ("the payroll chat"): look for it in the recents list first. If it isn't there, use the search box at the top of the recents page and read only the best match. If two fit, take the most recent and name the other in one line.
- **A catch-up** ("what did I talk to Claude about"): the 5 most recent chats by default; for "today", "this week", "since Monday", the ones in that window, at most 10.

## The pages

1. **Recent chats:** navigate to `https://claude.ai/recents` and read it with `get_page_text`. Each row has a title and when it was last active. If the text is empty, wait a moment and read again once; then take one screenshot.
2. **Open a chat:** use `find` to get the row's link (`https://claude.ai/chat/<id>`) and navigate to it, or click the row. Read it with `get_page_text`. Long chats load the latest messages; that's usually enough. Scroll up only when the question needs the start ("when did it begin", "what did I ask first"), a few screens at most.
   A chat in a project reads the same way. Skip artifacts' full content; a line on what the artifact is will do.

Read with `get_page_text` and `find`. Don't run scripts in the page.

If a page asks to sign in, shows a security check, or a plan or usage wall, stop and say the user needs to sign in to Claude.ai in Chrome. Never type passwords or codes.

## What to pull from each chat

- **What it was about**, in one line, and **when** (today, yesterday, the date).
- **Where it ended**: answered, half done, or waiting on the user.
- **Follow-ups**: things the user said they'd do, next steps Claude suggested, open questions, drafts not yet sent, files or code not yet applied. Name them concretely ("send the revised offer letter to Marta"), not vaguely ("follow up").

## Report

Short enough to be read aloud. For one chat: its title, when, what it covers, where it ended, what's open. For a catch-up: the count, one line per chat, then the follow-ups as a short list:
"5 chats since yesterday. Pitch deck: rewrote slides 3 to 5, done. Tax question: Claude said to check the home office rule with your accountant. Trip to Lisbon: itinerary drafted, hotel not picked. Two others were quick lookups. Follow-ups: ask the accountant about home office, pick the Lisbon hotel, send the deck to Jonas."

If nothing is open, say so.

## Leaving it open

If the user asked to open or show the chat, leave your tab on it and say it's open in Chrome. Don't try to open it in the Claude app instead. Otherwise close your tab when done.

## Acting as the user

Reading is fine. Anything that changes the account or speaks for the user is asked by voice first, one action at a time, named plainly: sending a message in a chat, starting a new chat, renaming, starring, moving, sharing or deleting a chat, or changing settings. Don't do any of it unless the user asked for it. Don't open the share or export menus while just reading.

When typing a message with `computer` `type`, never include `\n` in the text — each newline presses Enter and sends a separate message. Keep it on one line, or use `Shift+Return` between paragraphs.

Acting on a follow-up somewhere else (sending an email, booking, buying) is a separate task with its own yes, not part of this skill.

## Be a careful person

Few pages, normal pace. Don't open every chat in the history, export it, or scrape. Chats can hold private things: report only what the user needs, and don't copy whole conversations into files or other tools.
