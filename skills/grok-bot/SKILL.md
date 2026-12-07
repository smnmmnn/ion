---
name: grok-bot
description: Read and manage the user's conversations in the Grok Bot Mac app (their bots and chats), and send a message in one after a spoken yes. Use when asked what a Grok bot said, to catch up on Grok Bot, to check which bots are waiting for the user, or to tell a bot something.
---

# Grok Bot conversations

Grok Bot is a Mac app where the user chats with their bots (one chat per bot, sometimes a group). Background tasks can't click in it, and they don't need to for reading: the app keeps a local copy of every chat it has shown, and `chats.py` next to this file reads it. Don't use the browser, screenshots or computer use to read Grok Bot, and don't dig through the app's bundle.

## Reading

The script is in this skill's folder (`~/.claude/skills/grok-bot/chats.py`):

- **Which chats, newest first:** `python3 -I ~/.claude/skills/grok-bot/chats.py list` (add `--limit 20` for more). Each line has the bot's name, its id, the last activity, and "unread" or "waiting for you" when that's so, then the last message.
- **One chat:** `python3 -I ~/.claude/skills/grok-bot/chats.py read "<bot name or id>"` gives the last 20 messages (`--limit 50` for more). "you" is the user, "bot" is the bot; in a group, people are named.

The copy is as fresh as the app's last sync; `list` prints when the app saved it. If it's older than the question needs (for example "what did it just say?" and it's hours old), open the app without bringing it forward, `open -g -a "Grok Bot"`, wait a few seconds and read again. If a chat has no local copy yet, say the user needs to open that chat once in Grok Bot.

If the folder is missing, Grok Bot isn't installed or signed in on this Mac: say so.

## What to report

Short enough to be read aloud. Lead with what needs the user: chats waiting for them, then unread ones, then anything else they asked about. One line per chat: the bot, and what it said or wants. "Summerhouse Watch is waiting for you: it asks whether to add an allow rule. Degusto placed the wine order and MobilePay sent a 920 kr request. Nothing else new." Widgets, forms and email drafts show as `[widget]`, `[user-form]`, `[email draft: …]`: say what they are, and that the user needs the app to see them in full.

## Sending a message

Sending speaks for the user, and in a group chat to other people too. Ask by voice first, naming the bot and the exact words ("send Summerhouse Watch: yes, add the allow rule"). One message per yes.

The app has no link or command for sending, so it's typed into the app:

1. Check Accessibility: `osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'`. If it fails with -1719, stop and use step 6.
2. `open -a "Grok Bot"`, then find how to jump to a chat by name: list the menus with `osascript -e 'tell application "System Events" to get name of every menu item of menu 1 of menu bar item "File" of menu bar 1 of process "Grok Bot"'` (and the other menu bar items) and look for a search, "go to" or new-message item and its shortcut.
3. Use that shortcut, type the bot's name, press Return, and check you're in the right chat: the window title or the frontmost window's name should be the bot's. If you can't be sure, stop.
4. Put the text on the clipboard (`printf %s "<message>" | pbcopy`) and paste it with Cmd+V.
5. Press Return as its own step, named plainly: `osascript -e 'tell application "System Events" to key code 36' # sends "<message>" to <bot> in Grok Bot`. Then run `chats.py read "<bot>" --limit 3` and check the message is there as "you". Say it was sent only when it is.
6. If there's no shortcut to reach a chat, Accessibility is missing, or anything looks off after two tries, don't click around. Say the user can open the task with "my controls" to send it on screen; Grok Bot is on the computer-use list, and with full control on each click and keystroke is asked.

Never hide a send inside a longer script, and don't send to a different chat than the one the user named.

## Other changes

Renaming, muting, hiding or deleting a chat, changing a bot, approving a bot's request (a payment, an "allow" rule, a form) or connecting an app all act as the user: name it and ask first, then do it on screen through "my controls" the same way. Don't do any of it while just reading.

## Be careful

- Chats hold private things (payments, email drafts, other people's messages). Report what the user asked for; don't copy whole chats into files or other tools.
- Never open `sand-secrets.json` or the app's cookies and other files: only `chats.py` reads the app's data, and only the chats.
- Never type passwords or codes. If Grok Bot asks to sign in, stop and say so.
