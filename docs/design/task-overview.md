# Design: the task window

Status: prototype on branch `task-overview`. Phase 1 below is built; the rest is a plan.

Ion is meant to be used by voice, but you often end up back at the Mac. Then it's quicker to look than to ask: which tasks are running, what's waiting for you, what just failed. The task window is a desktop list of Ion's tasks, like the task list in the Claude desktop app. From it you can open any task's Claude Code session in Terminal.

![The task window with demo tasks](task-overview.png)

## What it shows

Three groups, in this order:

| Group | What's in it | Line under the title |
|---|---|---|
| **Needs you** | Tasks with a decision waiting | "Wants to push branch login-fix to origin" |
| **Running** | Running tasks | What it's doing now (`lastActivity`), e.g. "running npm test" |
| **Recent** | Done, failed or cancelled in the last 7 days, at most 30 | The spoken summary, or the first line of the error |

Each row shows a status icon, the title, a project label and how long ago it was last updated. Selecting a row shows its details on the right: status, project, folder, cost, the decision waiting (if any), what it was asked, and the result or error.

The project label is the task's project. If it has none, it's "Ion" for improvement builds, "Home" for tasks run in your home folder, and otherwise the folder's name. Most tasks today have no project (57 of 73), so this fallback matters.

## How you use it

It's a normal Mac window, not a popover. You read it, then switch to something else.

- **Open it:** "Show Tasks…" in Ion's menu-bar menu (⌘T while the menu is open). Phase 2 adds a voice command and a global shortcut.
- **Move around:** ↑/↓ choose a task, ⌘F filters by title, project or detail text.
- **Open in Terminal:** double-click a row, press Return, press ⌘O, or click the button. This runs `claude --resume` for the task's session in a new Terminal window, the same way `show_task` does. A running task opens as a copy (`--fork-session`), and the window says so: typing in the copy doesn't change the task.
- **Right-click** a row for Open in Terminal, Show Folder and Copy Summary.
- **Decisions** are shown but not answered here yet. The window says "Answer by voice or with a nod". See Phase 2.
- It updates every 2 seconds while it's open, and stops checking when you close it.

Nothing in the window can stop, delete or approve anything, so a click can't do harm. Those actions come later, one at a time (see the risks below).

## How it fits in

```
ion-ear  TaskOverviewWindow (SwiftUI, NavigationSplitView)
   │  GET  /tasks/overview         every 2 s while open
   │  POST /tasks/<id>/show        Open in Terminal
   ▼
ion-core  overview.ts  taskOverview(store.list(), workers.pendingDecisions())
          tools.ts     openTaskInTerminal(task)   ← also used by the show_task voice tool
```

- **Task data:** `Task` in `store.ts` already has everything needed: `status`, `title`, `project`, `cwd`, `createdAt`, `updatedAt`, `lastActivity`, `summary`, `error`, `costUsd`, `sessionId`, `followUps`. Decisions come from `Workers.pendingDecisions()`. No new fields are stored.
- **The view model** (`taskOverview()` in `ion-core/src/overview.ts`) is plain code without side effects and has unit tests. It groups, sorts and trims tasks, chooses the line under each title, and works out whether a task opens as itself, as a copy, or not at all (no session yet). The rules for that come from `sessionCommand()`, so the window and the voice tool agree.
- **Opening a session:** the body of `show_task` moved into `openTaskInTerminal()`. The voice tool and the new endpoint both call it. Both are logged: the tool through `tool.call`, the window as `task.shown {from: "overview"}`.
- **Auth:** both endpoints need the bearer token from `~/.ion/token`, like every other endpoint. The ear already reads that token.
- **The ear:** `TaskOverview.swift` holds the window, its model and a `TaskSource` protocol with two versions: one that talks to ion-core, and a demo one with made-up tasks. `IonEar --tasks-demo` opens the window with the demo tasks (`--live` uses ion-core). `IonEar --tasks-snapshot out.png` saves the window as a PNG and quits.

## Phases

**Phase 1: read and open (built)**
- `GET /tasks/overview`, `POST /tasks/<id>/show`, `openTaskInTerminal()` shared with `show_task`.
- The window, its menu item, keyboard and right-click actions, filter, demo and snapshot modes.
- Unit tests for the view model.

**Phase 2: answer and reach it fast**
- Answer decisions with buttons in the window: add `POST /decisions/<id>/answer`, which calls `workers.answer()`. This skips the voice-only `checkSpoken` guard on purpose, because a click is your own answer. Log it as `decision.answered {via: "screen"}`. Once answered, the ear stops waiting for a nod and drops the spoken question, as it does now.
- A `show_tasks` voice tool ("show me my tasks") that opens the window through a new `CoreMessage` `{type: "show_tasks"}`.
- A count in the menu bar (e.g. a dot when something needs you), and an optional global shortcut (a new `tasksHotkey` ear setting).
- While the window is open, have ion-core push changes over the existing `/ear` WebSocket (`{type: "tasks_changed"}`) instead of the window checking every 2 seconds.

**Phase 3: act on tasks**
- Send a follow-up from a text field (`message_task`), cancel (`cancel_task`, with a confirmation), and retry tasks that failed when ion-core restarted.
- Show outside Claude Code sessions (`list_outside_sessions`) as their own group, which you can see but not control.
- Show what each task changed (git diff stat for tasks in a repo) and links to what it made (notes, docs, PRs).
- Optional: a small panel that drops down from the notch, for a glance without opening a window.

**Phase 4: off the Mac**
- The same `/tasks/overview` data for the planned iPhone app (Phase 2 in [Status](../status.md)). Tasks should then live in a store that more than one reader can use safely.

## Risks and limits

- **A running task opens as a copy.** Terminal shows the session so far, and the copy doesn't change as the task goes on. The window says this; a live view would need something that follows the transcript as it grows (`~/.claude/projects/…/<session>.jsonl`).
- **Restarts mark running tasks failed.** `TaskStore` marks any running task as failed when ion-core starts, so after `rs` or an auto-restart the window fills with failures ("ion-core restarted while this task was running"). That's correct, but a "Continue" button (Phase 3) would make it easy to recover.
- **`lastActivity` only changes on tool calls**, so a task that's thinking for a long time looks stuck. `updatedAt` changes on every store write and is the better "last update" time; the window shows that.
- **Checking every 2 seconds** costs little (73 tasks is about 60 KB of JSON), but the response includes full instructions and results. If tasks pile up, trim them (`recentLimit`) or send only the selected task's full text.
- **ion-core and the ear can be out of date with each other.** The window says "this ion-core is too old" on a 404, rather than failing without a word.
- **Ion is a menu-bar app** (`.accessory`), so the window isn't in ⌘Tab or the Dock. That's fine for a quick look; if people keep it open, switch to `.regular` while it's showing.
- **The window could be used to approve things** once answering lands (Phase 2). Approvals from the screen must use the same decision ids and the same "answer once" rule as nods, so a click and a nod at the same moment can't both count. `workers.answer()` already handles that.
- **Private data:** results can include email or message text. The window is local, shows only what `GET /tasks` already returned, and saves nothing.
- **Off-screen snapshots** (`--tasks-snapshot`) draw the sidebar's selected row and icons badly (a black selection, faint icons), because the frosted sidebar background doesn't draw off screen. The real window still needs checking on screen.
- **Not yet tested by hand:** clicking Open in Terminal in the real window. It uses the same `osascript` call that `show_task` already uses.
