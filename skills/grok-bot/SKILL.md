---
name: grok-bot
description: Read and manage the user's conversations in the Grok Bot Mac app (their bots and chats), and, after a spoken yes, send a message or answer a bot's request (a choice, an approval or allow rule, a form) in the app. Use when asked what a Grok bot said, to catch up on Grok Bot, to check which bots are waiting for the user, or to tell a bot something.
---

# Grok Bot conversations

Grok Bot is a Mac app where the user chats with their bots (one chat per bot, sometimes a group). For reading, the app keeps a local copy of every chat it has shown, and `chats.py` next to this file reads it. Don't use the browser, screenshots or computer use for Grok Bot, and don't dig through the app's bundle: `chats.py` reads and `drive.py` acts.

## Reading

The script is in this skill's folder (`~/.claude/skills/grok-bot/chats.py`):

- **Which chats, newest first:** `python3 -I ~/.claude/skills/grok-bot/chats.py list` (add `--limit 20` for more). Each line has the bot's name, its id, the last activity, and "unread" or "waiting for you" when that's so, then the last message.
- **One chat:** `python3 -I ~/.claude/skills/grok-bot/chats.py read "<bot name or id>"` gives the last 20 messages (`--limit 50` for more). "you" is the user, "bot" is the bot; in a group, people are named.

The copy is as fresh as the app's last sync; `list` prints when the app saved it. If it's older than the question needs (for example "what did it just say?" and it's hours old), open the app without bringing it forward, `open -g -a "Grok Bot"`, wait a few seconds and read again. If a chat has no local copy yet, say the user needs to open that chat once in Grok Bot.

If the folder is missing, Grok Bot isn't installed or signed in on this Mac: say so.

## What to report

Short enough to be read aloud. Lead with what needs the user: chats waiting for them, then unread ones, then anything else they asked about. One line per chat: the bot, and what it said or wants. "Summerhouse Watch is waiting for you: it asks whether to add an allow rule. Degusto placed the wine order and MobilePay sent a 920 kr request. Nothing else new." Widgets, forms and email drafts show as `[widget]`, `[user-form]`, `[email draft: …]`: say what they are; `drive.py pending` shows what a request asks and its buttons.

## Acting in the app: `drive.py`

`drive.py` (next to `chats.py`) drives the app itself. Run it as `python3 -I ~/.claude/skills/grok-bot/drive.py <command>`. Each command does one thing and checks it:

- `check`: is the app running and signed in, and is `ion-ax` (the helper that presses and types) allowed under Accessibility. Run it first.
- `open "<bot>"`: shows that chat, through the app's own link (`grokbot://app/v1/agent?id=…`), and waits until the app has switched to it. Doesn't need Accessibility.
- `pending "<bot>"`: what the bot is waiting on (choices, approvals, permissions, forms) and their button labels, from the local copy. `--all` includes the answered ones. Doesn't need Accessibility.
- `screen "<bot>"`: opens the chat and lists what's on screen: the message box and what's in it, buttons, form fields.
- `draft "<bot>" "<text>"`: puts the text in the chat's message box and reads it back. Doesn't send. It won't overwrite a draft that's already there; say so and ask before `clear`.
- `clear "<bot>"`: empties that chat's message box.
- **`send "<bot>" "<text>"`**: acts as the user. Drafts the text, presses Send, then waits until the message appears in the chat as "you".
- **`press "<bot>" "<button label>"`**: acts as the user. Presses the only button with exactly that label in that chat (a choice, Allow, Deny, Approve, Submit…), then checks the request shows as answered.
- **`fill "<bot>" "<field>" "<text>"`**: acts as the user. Types into one form field. It refuses password, code and other secret fields.

Every command finds the chat by name (or id) and stops if more than one chat matches. Before typing or pressing anything it checks that the app is showing that chat and that the screen agrees, and it does nothing if it can't confirm. Its last line says what happened. When it says it stopped, nothing was done: tell the user why. Don't work around it with clicks or keystrokes.

### Sending a message

Sending speaks for the user, and in a group chat to other people too.

1. Ask by voice first, naming the bot and the exact words: "Send Summerhouse Watch: yes, add the allow rule?" One message per yes.
2. Run `send` as its own step, with the message exactly as the user agreed to it. Never put a send inside a longer script.
3. Say it was sent only when the output says "confirmed in the chat". If it only says it pressed Send, check with `chats.py read "<bot>" --limit 3` before you say anything.

Messages up to 1000 characters on one line go in through the app's own "prompt" link. Longer ones are pasted. Never send to a chat other than the one the user named.

### Answering a bot's request

Choices, approvals ("allow" rules, payments, running a task, connecting an app) and forms all act as the user.

1. `pending "<bot>"` to see what it's asking and the exact button labels; `screen "<bot>"` if you need what's on screen now.
2. Tell the user what the request is and ask which answer, by voice: "Summerhouse Watch asks to add an allow rule for Gmail. Allow it?"
3. `press "<bot>" "<exact label>"` for that one answer. For a form, `fill` each field the user gave you, read it back, then press `Submit` after a yes.
4. Report what the output says.

Sign-in forms, passwords, codes and card details are never filled. The user does those on screen. If a payment or purchase needs a passkey or the X app, say the user has to approve it there.

### If Accessibility isn't allowed

`open` and `pending` still work. Everything else stops with "Accessibility is not allowed". Run `check`: it lists `ion-ax` in System Settings > Privacy & Security > Accessibility and opens that page. Tell the user once to turn `ion-ax` on there. It is one helper at a fixed path with a fixed signature, so the switch stays on whoever runs it and across rebuilds; nothing needs restarting. Don't ask them to do the action on screen unless they'd rather.

The on-screen parts were written before Accessibility was allowed, so the first runs are new. If `screen` stops because it can't confirm the chat, or a button isn't found, pass on what it printed rather than trying something else.

## Other changes

Renaming, muting, hiding or deleting a chat, or changing a bot's settings: there's no command for these. Name it, and say the user does it on screen.

## Be careful

- Chats hold private things (payments, email drafts, other people's messages). Report what the user asked for; don't copy whole chats into files or other tools.
- Never open `sand-secrets.json` or the app's cookies and other files: only `chats.py` and `drive.py` read the app's data (chats, which chat is open, signed-in status).
- Never type passwords or codes. If Grok Bot asks to sign in, stop and say so.
- Never press, fill or send while only reading, and never more than the one thing the user said yes to.
