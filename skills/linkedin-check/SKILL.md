---
name: linkedin-check
description: Check the user's LinkedIn quickly in their own Chrome (Claude in Chrome) - unread messages, pending connection requests and notifications. Use when asked to read LinkedIn messages, check connection requests, or "update me on LinkedIn".
---

# Checking LinkedIn

The user wants a fast, spoken-length update on their LinkedIn. Use Claude in Chrome: it is their own Chrome, already signed in. Go straight to the right pages by URL, read them as text, and don't click around more than you need to.

Only Claude Code has Claude in Chrome. If you are another agent and its tools aren't there, don't try another browser or ask the user to sign in: hand the whole request to Claude on Ion's board, `start "<the request, in full>" --to claude`, and end with one line saying Claude is on it. Ion tells the user Claude's answer.

## Setup (one step)

Load the Chrome tools in a single ToolSearch call:
`select:mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_create_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__get_page_text,mcp__claude-in-chrome__find,mcp__claude-in-chrome__computer,mcp__claude-in-chrome__tabs_close_mcp`

Call `tabs_context_mcp`, then open **one** new tab with `tabs_create_mcp` and do everything in it. Leave the user's other tabs alone.

## Do only what was asked

| They asked for | Visit |
|---|---|
| "my LinkedIn messages" | Messages |
| "connection requests" / "invitations" | Invitations |
| "update me on LinkedIn" / "check my LinkedIn" | Messages, then Invitations, then Notifications |

## The pages

Navigate straight to these URLs. After each load, read with `get_page_text` (fast, no screenshots). Take a screenshot only if the text comes back empty or makes no sense.

1. **Messages:** `https://www.linkedin.com/messaging/`
   The conversation list shows each sender, a preview of the last message and the time. Unread ones are marked (bold, or "unread" in the text). Report the unread ones; if there are none, say so and mention the two or three most recent.
   Only open a conversation when the preview is cut off and the user asked to hear the messages. Opening one marks it read on LinkedIn, so open at most the few unread ones that matter.
2. **Invitations (connection requests):** `https://www.linkedin.com/mynetwork/invitation-manager/received/`
   (If that redirects or is empty, try `https://www.linkedin.com/mynetwork/invitation-manager/`.) For each pending request: name, headline, mutual connections, and any note they wrote. Don't open their profiles.
3. **Notifications:** `https://www.linkedin.com/notifications/`
   Only the newest handful that matter: mentions, comments on the user's posts, job or profile-view news. Skip "you appeared in searches", birthdays and suggested posts unless nothing else is there.

If a page asks to sign in or shows a security check, stop and say the user needs to sign in to LinkedIn in Chrome. Never type passwords or codes.

## Report

Keep it short enough to be read aloud. Lead with counts, then the people:
"3 unread messages: Anna Meier asking about a call next week, a recruiter from Acme, and Tom about the meetup. 2 connection requests: Lisa Chen, product lead at Foo, 4 mutual connections, and a sales rep with no note. Nothing else new."

Close your tab when done.

## Acting as the user

Reading is fine. Replying, accepting or ignoring a request, connecting, liking or anything else that acts as the user is asked by voice first, one action at a time, named plainly ("accept Lisa Chen's connection request"). Don't do it as part of a check unless the user asked for it.

## Be a careful person

Few pages, normal pace. Don't scroll endlessly, open profiles in bulk, or scrape. If there are many unread items, report the first ten and say how many more there are.
