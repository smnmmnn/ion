# Voice tools

These are the tools the voice model can call. ion-core runs them (`ion-core/src/tools.ts`).

## Quick answers

`lookup` answers a question in the same turn. It makes one read-only Claude call (Haiku by default, `ION_LOOKUP_MODEL`) that can use your Claude connectors, such as Gmail and meeting notes, plus files and the web. In testing it took 8–11 s and cost about $0.005. The same question as a task took 30 s and cost $0.51. You hear a soft tick while it runs. It gives up after `ION_LOOKUP_TIMEOUT_MS`.

Lookup also reads Apple Notes ("read me the LinkedIn draft note"), through two read-only tools that run fixed AppleScript in the Notes app (`ion-core/src/notes.ts`). The first time, macOS may ask whether ion-core may control Notes; allow it in System Settings, Privacy & Security, Automation. Questions about Ion itself, like "where are skills kept?" or "how does the retro work?", go to lookup too, which answers from these docs instead of guessing.

Ion keeps no memory file. Every conversation is saved in `~/.ion/sessions` and every task in `~/.ion/tasks.json`, and that record is what it remembers from. "Remember that my sister is Ana" needs no tool: Ion says it back ("Ana, your sister. Got it."), so the name is also written down in Ion's own words, which are exact.

"What did I say about Magnus last week?", "what was that café called?" or "what did we do on Tuesday?" go to `recall`. It answers at once (a search takes a few milliseconds) from a search index that ion-core keeps in memory (`ion-core/src/recall.ts`). The index covers everything you and Ion said, the updates Ion gave you, lookups, every task, your Claude memory (`~/.claude/CLAUDE.md` and each project's `memory/` folder) and every prompt you typed into Claude Code (`~/.claude/history.jsonl`). Ion answers from the passages it finds, with the turns around each, and says when you said it. Asked about a day or a week, recall also lists the tasks from that time. The index is built when ion-core starts (about 150 ms) and picks up new lines as they're written. Passwords, tokens and keys you once pasted into Claude Code are replaced with `[secret]` before Ion sees them.

When the passages don't answer it, or you ask Ion to dig, `recall` goes deep: a task that also searches every full Claude Code session (`~/.claude/projects`) and tells you the answer when it's done, usually within a few minutes. It only reads: no shell, no edits, no browser, and it stops at $2. A question that also needs your mail or calendar goes to lookup, which searches the same record in one call next to your connectors. Claude.ai chats aren't on the Mac, so they aren't part of any of it; "check my Claude chats" reads them in Chrome instead (the claude-chats skill). Where everything lives is listed in `ion-core/src/record.ts`.

How Ion should behave from now on ("always answer in German") isn't a fact to look up later; that goes on the improvement list. See [Recall](design/recall.md) for where this is going.

"What can you do?" or "which connectors do you have?" gets an answer straight away, with no lookup: at the start of each conversation Ion is told which of your Claude connectors are signed in and which skills are installed (each with what it's for), so it names real ones ("I can read your Gmail and Slack, check LinkedIn in Chrome…"). A connector you add shows up within half an hour; a new skill shows up in the next conversation. Ion keeps the last connector list on disk, so a restart (after merging an improvement) doesn't make it forget them. If you tell Ion a connector is already connected, it believes you and tries it instead of arguing.

Ion can't see your screen, but a task can take a screenshot and read it, so "can you look at what's on my screen?" starts a task.

## Time

`current_time` gives the local date, time and time zone (the Mac's, or `ION_TIMEZONE`). Each conversation also starts with today's date.

## Costs

`spending` tells you what Ion has cost today, in the last 7 days, the last 30 days (the default) or ever. Ask "what is Ion costing me?". It adds up the Claude cost of each task Ion ran, and names the priciest ones. Quick lookups and self-reviews aren't counted yet.

OpenAI costs (the voice) are only included if you set `OPENAI_ADMIN_KEY`, because OpenAI's billing data needs an admin key, not the normal API key. Make one under Admin keys in the OpenAI dashboard. It covers your whole OpenAI account, so other apps on the same account show up too.


## Tasks

- `dispatch_task` starts a task. Tasks run in parallel: a new one starts right away, even while others run, so Ion never calls it queued.
- `list_tasks`, `get_task` and `whats_new` say how things are going. `list_tasks` always includes every running task, plus the latest finished ones. Ask about an older task by what it was about ("what happened to the CRM research?") and Ion searches every task it ever started, by title and by what it was asked to do, before saying it can't find it.
- If Ion restarts while a task is running, the task stops. You hear about it once Ion is back ("the CRM research stopped when Ion restarted, want me to carry on?"), and saying yes picks it up where it left off.
- `message_task` sends a running task more instructions; if the task is mid-step, it reads them when that step ends. It works on finished tasks too, which is how finished work on a branch gets landed: say "merge the login fix" and Ion asks that same task to merge its branch and clean up, instead of starting a separate task to do it. The merge still asks you first. `cancel_task` stops one.
- `answer_decision` answers a worker's question.
- `give_controls` and `take_controls` hand a task between Ion and you, like the controls of a plane. See [Taking the controls](#taking-the-controls) below.
- `list_outside_sessions` reports Claude Code sessions you started yourself, in a terminal or the Claude app, that run next to Ion's tasks. Say "what other Claude sessions are running?". Ion tells you each one's project and how long it has run. It can see them but not their progress, and can't message or stop them.
- `list_projects` lists the folders in `ION_PROJECTS_ROOT`, so "in the ion project" works. Tasks without a project run in `ION_DEFAULT_CWD`.

### Taking the controls

A task is either with Ion (in the background, by voice) or with you (on screen), never both. That way only one process ever writes to its Claude Code session.

- **"My controls"** (or "show me the login fix", "let me take that one"): Ion stops its own worker and opens the task's real session in a terminal window (Terminal, or what `ION_TERMINAL` says). If the work wasn't finished, it keeps going there straight away, so you watch it and steer it (Esc to interrupt, or type). Ion answers "Your controls. It's still going on your screen." A finished task just opens, ready for you to read the whole session or type, and Ion answers "Your controls." You can take any task this way, running or finished. Right after Ion reports a task done, "show me it" opens that one; with several running, Ion asks which. The step the worker was in the middle of starts over on screen. If the worker was waiting on a question for you, you decide it on screen instead. Ion says nothing more about the task while you have it.
- **"Your controls"** (or "take it from here"): Ion closes the session on your screen if it's still open, answers "My controls.", reads what you did there, and carries on if there's work left. Add what you want next: "your controls, and add a test for logout".
- **Closing the session on screen** gives the task back too. If Ion was mid-work when you took it, it says "My controls on the login fix…" and carries on. A finished task just goes back to the list.
- If the session never shows up on screen within a minute (the terminal didn't open), Ion takes the task back.

Ion finds your screen session by looking for `claude --resume <session id>` in the process list. If you open the session some other way (the `claude --resume` picker, or the Claude app), Ion can't see it and takes the task back after a minute, so use "my controls" to open it. Every task's session also shows up in `claude --resume`, titled `[ion t3] …`.

Tasks can also **browse in your own Chrome** (Claude in Chrome), signed in as you, for sites without an API such as LinkedIn. Reading pages, messages and notifications doesn't ask. Anything that acts as you (sending, posting, connecting, liking, commenting, buying) always asks first, even in autonomous mode. Workers never sign in. `ION_WORKER_CHROME=0` turns Chrome off for tasks.

For LinkedIn there's a ready-made skill: say "read my LinkedIn messages", "check my connection requests" or "update me on LinkedIn" and the task goes straight to the messages, invitations and notifications pages, reads them as text, and gives you a short spoken rundown: who wrote, who wants to connect, what's new. It opens a conversation only when the preview is cut off (that marks it read on LinkedIn). Replying or accepting a request still asks you first.

Tasks can also **use the apps on your Mac** (the Claude app, Notes, Calendar, Mail, Music and so on), so say "use the Claude app" when you'd rather not go through the browser. Notes works both ways: a task can create a note and read notes back to you, including searching what's in them. That includes apps you already have open: ask about "the email I have open" or "what's in my front window", or to reply in the chat that's open, and a task finds the app that's running, reads what's in it and works there, without bringing it to the front or closing anything. They use the app's own command-line tool, AppleScript, your Shortcuts, or the app's menus and keyboard shortcuts, and only script clicks in an app's windows as a last resort. They can't look at a window and click in it the way you would: if only that will do, Ion says so, and you can open the task on screen with "my controls" instead (where Ion can click too, if full control is on). These steps are ordinary commands: in careful mode each one asks first, and a step that sends something as you says so in the question. Unlike Chrome, they don't always ask in autonomous mode.

## Settings

- `set_autonomy` changes how often workers ask you first. See [Safety](safety.md).
- `set_voice` changes Ion's voice straight away, in a fresh session.

## The Mac

- `open_on_mac` opens a website or app.
- `list_shortcuts` and `run_shortcut` run your Apple Shortcuts, which can call or message people or control your home. Ion asks you before running one.


## Improving Ion

`give_feedback`, `feedback_status`, `act_on_feedback` and `set_improve_mode` let you improve Ion by voice. See [The improvement loop](feedback-loop.md).

## Ending

`end_conversation` closes the conversation when you say goodbye.

Ion closes the conversation only once its goodbye has finished playing, and `set_voice` starts the fresh session after the current reply, so the last thing Ion says is always heard.
