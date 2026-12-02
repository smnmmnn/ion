# Browser steps in the user's own Chrome ask only when they act as the user

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Claude in Chrome drives the user's own Chrome, signed in to their accounts. Looking around has no effect on any site. A click or typed text can send, post, buy or delete as the user, and some tools (running JavaScript, uploading files) can change things in ways a short summary won't show.

## Decision
- Reading tools (tabs, navigate, read page, find, console and network logs and the like) and look-only computer actions (screenshot, scroll, zoom, hover, wait) are allowed.
- Credential tools are denied: workers never sign in; the user does that themselves, and the worker stops and says which site needs it.
- A click, key or form fill is asked, with `always`, only when its words (`action_summary`, text, value) match `ACTS_AS_USER`: send, post, buy, delete, connect, sign out and the like. Otherwise it runs.
- A batch is checked step by step; the first step that isn't allowed decides.
- Any other browser tool (`javascript_tool`, `file_upload`, `upload_image`, and anything new) is asked, with `always`.

## Consequences
- Allowing unknown browser tools would let new tools act unseen.
- Letting workers use the credential tools would have them sign in as the user.
- Dropping `always` would let autonomous tasks post or buy as the user.

## Where
- `ion-core/src/policy.ts`: `browserStep`, `BROWSER_READ`, `BROWSER_CREDENTIALS`, `BROWSER_LOOK`, `ACTS_AS_USER`
