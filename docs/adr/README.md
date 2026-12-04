# Decision records

Why Ion's code is the way it is. Code has no comments (see [Development](../development.md#comments)), so a non-obvious decision — a trade-off, an outside constraint, a rule someone might "simplify" and break — is written up here instead.

One file per decision, numbered in order. Each says what forced it, what was decided, what would break without it, and where in the code it lives (file and function, never a line number). When the code changes, update or retire the record in the same change.

To add one: copy the shape of an existing record, take the next number, and add it to the list below.

## Records

### Comments

- [0001](0001-code-has-no-comments.md): Code has no comments

### Safety and permissions

- [0002](0002-browser-steps.md): Browser steps in the user's own Chrome ask only when they act as the user
- [0003](0003-command-risk-check.md): Shell commands are checked for risk part by part, with a few whole-command and path rules
- [0004](0004-computer-use-guardrails.md): Computer use is limited by rules in code, and fails closed
- [0005](0005-heredoc-text-is-data.md): Heredoc text fed to a non-shell program isn't checked for risky commands
- [0006](0006-macos-permissions-asked-at-setup.md): macOS permission questions are asked at setup, and only checked at run time
- [0007](0007-on-screen-session-rules.md): On-screen sessions carry Ion's computer-use rules as Claude Code settings and a hook
- [0008](0008-one-pilot-per-task.md): Exactly one of Ion or the user has the controls of a task
- [0009](0009-spoken-questions-plain-words.md): Permission questions and problems are worded to be heard, not read
- [0010](0010-worker-permissions-two-layers.md): Worker permissions have two layers: Claude Code's rules, then Ion's risk check

### Phone

- [0065](0065-phone-page-over-tailscale-serve.md): The phone page is served on its own loopback port, reached only through Tailscale Serve
- [0066](0066-web-push-without-an-account.md): Notifications use standard Web Push from the Mac, with no account or push app

### Self-improvement, retro and reload

- [0011](0011-detect-outside-claude-sessions.md): Ion finds Claude Code sessions it didn't start from the process list
- [0012](0012-dev-reload-waits-for-idle.md): In development, ion-core restarts itself only when the code typechecks and Ion is idle
- [0013](0013-feedback-rubric.md): Feedback is ranked with a fixed four-part rubric
- [0014](0014-name-feedback-by-summary.md): The user names a feedback item by what it's about, not by its id
- [0015](0015-reconcile-outside-merges.md): The improvement list notices fixes that reached main some other way
- [0016](0016-retro-files-only-voice-errors.md): The automatic review after each conversation records numbers, and files only repeated voice errors
- [0017](0017-retro-one-item-per-problem.md): The review files one item per problem and respects the user's no
- [0018](0018-self-improvement-guardrails.md): Ion's changes to itself are built apart, checked by ion-core, and merged only on a spoken yes

### Voice, tasks and state

- [0019](0019-check-users-own-words.md): Check the user's own words before acting on a yes
- [0020](0020-coerce-voice-tool-args.md): Voice tool arguments are coerced, not trusted
- [0021](0021-drop-news-already-told.md): Drop queued updates the user already has
- [0022](0022-ear-core-protocol.md): ion-ear and ion-core talk over a local, token-protected WebSocket
- [0023](0023-headset-reported-twice.md): Greet only when the headset has just gone on (superseded by 0071)
- [0024](0024-lookup-read-only-fast-path.md): Quick questions go to one read-only Claude call
- [0025](0025-merge-with-uncommitted-changes.md): Merge an improvement even with uncommitted changes, by stashing them by name
- [0026](0026-no-shell-user-words-as-arguments.md): Run programs without a shell; the user's words are only arguments
- [0027](0027-notice-timing.md): Updates wait for a gap, and quiet time counts from the last word
- [0028](0028-openai-costs-admin-key.md): OpenAI costs come from the organization Costs API, with an admin key
- [0029](0029-phrasing-templates-and-ref-tags.md): What Ion says comes from templates; ids ride in a tag that is never read aloud
- [0030](0030-redact-logs.md): Mask the user's email and home folder in logs
- [0031](0031-repeat-cut-off-update.md): Say an update again once if the user talked over it
- [0032](0032-services-and-skills-in-instructions.md): The voice model is told the user's real services and skills
- [0033](0033-session-log-per-conversation.md): One log file per conversation, starting with the exact instructions
- [0034](0034-skills-registry-read-only.md): The skills registry only recommends; installing needs a spoken yes
- [0035](0035-state-in-json-files.md): Ion's state lives in small JSON files, written safely
- [0036](0036-voice-settings.md): Voice settings persist, and voice names are checked when loaded

### The ear

- [0037](0037-carbon-hotkey.md): The talk shortcut uses a Carbon hot key
- [0038](0038-config-loading.md): Ear settings are read once, from ear.json and then environment variables
- [0039](0039-core-announcements-in-conversation.md): ion-core's announcements are added to the conversation
- [0040](0040-headset-detection.md): AirPods are detected from CoreAudio's device list
- [0041](0041-listen-modes.md): The ear has two listen modes: wake phrase and stem press
- [0042](0042-main-thread-delivery.md): Callbacks are delivered on the main thread and asserted, not hopped
- [0043](0043-notch-overlay-panel.md): The notch overlay is a click-through panel that polls the pointer
- [0044](0044-notch-ribbon-rendering.md): The notch ribbon is drawn every frame without going through SwiftUI state
- [0045](0045-realtime-audio-direct.md): Voice audio goes straight to OpenAI; ion-core handles tools
- [0046](0046-realtime-transcripts.md): Ion's transcript is also taken from response.done
- [0047](0047-record-audio-off-by-default.md): Saving conversation audio is off by default
- [0048](0048-wake-phrase-recognition.md): The wake phrase is heard on the Mac and biased toward "Ion"
- [0061](0061-stem-press-two-paths.md): A stem press is caught on two paths, and Ion never mutes
- [0062](0062-app-icon-drawn-in-code.md): The app icon is drawn in code, and Ion shows in the Dock only while the Tasks window is open
- [0064](0064-mic-engine-released-off-main-thread.md): The mic's old audio engine is released off the main thread

### Launcher, signing and CI

- [0049](0049-docs-review-opens-guarded-pull-requests.md): The docs review only opens guarded pull requests
- [0050](0050-docs-review-runs-the-claude-cli-on-push.md): The docs review runs the Claude Code CLI itself on push
- [0051](0051-ion-core-runs-as-a-launchd-agent.md): ion-core runs as a launchd agent, set up by ./ion
- [0052](0052-restart-never-breaks-a-working-ion.md): ./ion never cuts off work or leaves Ion broken
- [0053](0053-sign-ion-with-a-local-certificate.md): Sign Ion with a local self-signed certificate

### Tests and evals

- [0054](0054-docs-are-checked-by-tests.md): Docs coverage is checked by tests; the writing is checked elsewhere
- [0055](0055-eval-cases-stay-on-this-mac.md): Eval cases stay on this Mac, never in the repo
- [0056](0056-eval-click-limit-is-not-refusing-apps.md): Saying a click needs full control is not refusing apps
- [0057](0057-eval-replay-is-text-only.md): Eval replays are text only, and nothing real runs
- [0058](0058-eval-rules-and-judge.md): Eval checks are regex rules from real problems, plus an LLM judge
- [0059](0059-real-git-and-temp-homes-fake-agents.md): Tests use real git and a temp Ion home, and fake the agents, screen and clock
- [0060](0060-retro-files-through-ion-core.md): `npm run retro -- --apply` files through the running ion-core
- [0063](0063-ear-tests-without-xcode.md): The ear's tests also run with only the Command Line Tools
- [0067](0067-updates-never-lost-to-a-busy-reply.md): An update the voice model refused goes back in the queue
- [0068](0068-phone-confirms-updates-by-the-reply.md): The phone confirms an update by its reply, and waits out short drops
- [0069](0069-phone-page-plays-no-chime.md): The phone page plays no chime, because an audio context silences the call on iOS
- [0070](0070-mac-ear-stands-by-for-the-phone.md): The Mac ear stands by during a phone call, so it never takes the AirPods back
- [0071](0071-ion-steps-aside-for-calls.md): Ion steps aside while another app uses the mic, and doesn't greet when the AirPods connect
- [0072](0072-airpods-out-means-work-stops.md): AirPods out means work stops: updates wait, and coming back is one briefing
- [0073](0073-one-record-of-where-ion-is.md): One record of where Ion is (phone call, Mac, nowhere), and updates go there
- [0074](0074-stem-presses-that-come-on-their-own.md): Stem presses that come on their own: a longer connect grace, and media presses off after two silent press-opened conversations
