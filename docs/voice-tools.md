# Voice tools

These are the tools the voice model can call. ion-core runs them (`ion-core/src/tools.ts`).

## Quick answers

`lookup` answers a question in the same turn. It makes one read-only Claude call (Haiku by default, `ION_LOOKUP_MODEL`) that can use your Claude connectors, such as Gmail and meeting notes, plus files and the web. In testing it took 8–11 s and cost about $0.005. The same question as a task took 30 s and cost $0.51. You hear a soft tick while it runs. It gives up after `ION_LOOKUP_TIMEOUT_MS`.

Lookup also reads Apple Notes ("read me the LinkedIn draft note"), through two read-only tools that run fixed AppleScript in the Notes app (`ion-core/src/notes.ts`). The first time, macOS may ask whether ion-core may control Notes; allow it in System Settings, Privacy & Security, Automation. Questions about Ion itself, like "where are skills kept?" or "how does the retro work?", go to lookup too, which answers from these docs instead of guessing.

Ion can't see your screen, but a task can take a screenshot and read it, so "can you look at what's on my screen?" starts a task.

## Time

`current_time` gives the local date, time and time zone (the Mac's, or `ION_TIMEZONE`). Each conversation also starts with today's date.

## Costs

`spending` tells you what Ion has cost today, in the last 7 days, the last 30 days (the default) or ever. Ask "what is Ion costing me?". It adds up the Claude cost of each task Ion ran, and names the priciest ones. Quick lookups and self-reviews aren't counted yet.

OpenAI costs (the voice and dictation) are only included if you set `OPENAI_ADMIN_KEY`, because OpenAI's billing data needs an admin key, not the normal API key. Make one under Admin keys in the OpenAI dashboard. It covers your whole OpenAI account, so other apps on the same account show up too.

## Memory

`remember` saves a lasting fact to `~/.ion/memory.md`: names and how to spell them, people, preferences, corrections. It's a plain list you can edit. Every conversation starts with it, plus a short recap of recently finished tasks.

## Tasks

- `dispatch_task` starts a task. Tasks run in parallel: a new one starts right away, even while others run, so Ion never calls it queued.
- `list_tasks`, `get_task` and `whats_new` say how things are going.
- `message_task` sends a running task more instructions; if the task is mid-step, it reads them when that step ends. `cancel_task` stops one.
- `answer_decision` answers a worker's question.
- `show_task` opens a task's Claude Code session in a Terminal window, so you can watch it or take over. Say "show me the login fix". For a finished task you get the real session and can carry on typing. A task that is still running opens as a copy of the session so far, so typing there doesn't change the task. Every task's session also shows up in `claude --resume`, titled `[ion t3] …`.
- `list_outside_sessions` reports Claude Code sessions you started yourself, in a terminal or the Claude app, that run next to Ion's tasks. Say "what other Claude sessions are running?". Ion tells you each one's project and how long it has run. It can see them but not their progress, and can't message or stop them.
- `list_projects` lists the folders in `ION_PROJECTS_ROOT`, so "in the ion project" works. Tasks without a project run in `ION_DEFAULT_CWD`.

Tasks can also **browse in your own Chrome** (Claude in Chrome), signed in as you, for sites without an API such as LinkedIn. Reading pages, messages and notifications doesn't ask. Anything that acts as you (sending, posting, connecting, liking, commenting, buying) always asks first, even in autonomous mode. Workers never sign in. `ION_WORKER_CHROME=0` turns Chrome off for tasks.

For LinkedIn there's a ready-made skill: say "read my LinkedIn messages", "check my connection requests" or "update me on LinkedIn" and the task goes straight to the messages, invitations and notifications pages, reads them as text, and gives you a short spoken rundown: who wrote, who wants to connect, what's new. It opens a conversation only when the preview is cut off (that marks it read on LinkedIn). Replying or accepting a request still asks you first.

Tasks can also **use the apps on your Mac** (the Claude app, Notes, Calendar, Mail, Music and so on), so say "use the Claude app" when you'd rather not go through the browser. Notes works both ways: a task can create a note and read notes back to you, including searching what's in them. They use the app's own command-line tool, AppleScript or your Shortcuts, and only click through an app's windows as a last resort. These steps are ordinary commands: in careful mode each one asks first, and a step that sends something as you says so in the question. Unlike Chrome, they don't always ask in autonomous mode.

## Settings

- `set_autonomy` changes how often workers ask you first. See [Safety](safety.md).
- `set_voice` changes Ion's voice straight away, in a fresh session.

## The Mac

- `open_on_mac` opens a website or app.
- `list_shortcuts` and `run_shortcut` run your Apple Shortcuts, which can call or message people or control your home. Ion asks you before running one.

## Dictation

`dictate` handles "hey Ion, dictate …" during a conversation. The conversation closes and the ear's dictation takes over. See [Dictation](dictation.md).

## Improving Ion

`give_feedback`, `feedback_status`, `act_on_feedback` and `set_improve_mode` let you improve Ion by voice. See [The improvement loop](feedback-loop.md).

## Ending

`end_conversation` closes the conversation when you say goodbye.
