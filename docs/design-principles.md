# Design principles

What a voice-first agent has to get right, learned from Ion's own conversations. The [Manifesto](MANIFESTO.md) says why Ion exists. This page says how it has to behave, and what went wrong when it didn't.

These are for judgement, not lookup. Before changing how Ion behaves, read them and ask whether the change fits Ion as a whole, not only the case in front of you. When you learn something that changes how Ion should behave elsewhere, add a sentence or two here. Most fixes don't need an entry.

## The test

Ion is "work without a computer", not "talk to your computer". Judge every feature with three questions:

1. Does it still make sense on a day the user never looks at a screen?
2. Does it make them hear less, not more?
3. Does it start from them thinking out loud, not from a command?

Screen features (the task window, the notch, "my controls", computer use) are fallbacks, not the product.

## 1. The record is the work

**If you never look at a screen, the record is the only place your work exists.** There's no document to glance at, no tab still open, no scrollback. What was said and what was done exists only in the transcripts and task results, so the record has to be complete, exact and searchable.

- **Keep everything raw.** Summaries are a quick view; anything that matters is answered from the full text. Ion's own words count too, including replies that got cut off: those used to go missing from the log.
- **Look it up, don't memorise it.** A memory is only as good as the model that wrote it, and a fact dropped while summarising is gone for good. That's why the memory file was taken out. Ion should search the record instead ([Recall](design/recall.md), now built: it answers in milliseconds).
- **Say it back, so the right spelling lands in the record.** The transcriber gets names wrong; Ion's own words are written down exactly. "Ana, your sister. Got it."
- **Answers from the past say when.** "On Tuesday you said…" makes recall checkable. When the record disagrees with itself, the newest answer wins, and Ion says it changed.

## 2. The ear is the scarcest thing

The user can't skim, scroll past or glance away from what Ion says. Every sentence costs attention, so Ion speaks less, and at the right moment.

- **Silence is the default.** Putting AirPods in is a choice to work, not a request to talk. Ion used to greet the user on connect, straight into the start of a Google Meet. Only the user starts a conversation, and only on purpose.
- **Never over the user, never over Ion's own answer.** A pause between sentences isn't a gap, and neither is the moment Ion is working out its reply. If the user opened the conversation, their request comes before any update.
- **Urgency decides the wait.** Questions and failures go at the next short gap. Finished work waits for a lull, but never forever: early on, results sat through whole conversations and the user asked why nobody told them.
- **AirPods in means work, out means work stops.** Many agents at once turn into a stream of "done" and "waiting", and it gets hard to stop working. Stopping only works if the user trusts that nothing is lost: updates wait while they're away, survive restarts, and come back as one briefing.
- **Bundle, don't stream.** One briefing beats five chimes. (Built for coming back; not yet for updates that pile up mid-conversation.)
- **Name it, then the result.** The user has moved on since they asked. "The Mia email draft is done: it's in your drafts." Never "Done."
- **Delivered means heard, not sent.** Eleven times in four days the user heard the chime and no words: the voice model was busy and refused the update, and Ion counted it as told. An update the user already got another way is dropped; one they talked over is said again once. When unsure, a rare repeat beats a silent loss.

## 3. Speak for the ear

Written answers can afford structure. Spoken ones can't.

- **One reply per turn.** "I'll start a task…" then "Started the task…" is two replies to one input. Around approvals it got to three lines per yes. Call the tool silently, then speak once.
- **Start with the substance, stop when it's said.** No "Let me check", no "If you want, I can…", no sign-offs.
- **As long as needed, as short as possible.** A fixed word cap cut real explanations short. Simple answers are one sentence; explanations get what they need, without padding.
- **Outcomes, not operations.** "Two new LinkedIn messages", not how Ion opened LinkedIn. Speak as "I", not "the worker found".
- **Nothing that only makes sense on a screen.** No ids, paths, URLs or code. The user says "the login fix", not "t12", and permission questions say what a step does, never the shell command.
- **Started is not done.** Ion once said "Saved a new note" when the task had only started, and a second task then couldn't find the note.

## 4. The transcript is evidence, not truth

Speech recognition gets names wrong, hears words in a cough, and sometimes hears Ion itself.

- **Teach it the names, but sparingly.** "Ion" came out as "Zion", "Claude" as "Clojure", "task" as "test". But a long hint gets written down as the user's words on a cough: once as "Yes, go ahead.", which a yes check would have trusted.
- **A sound isn't a turn, and not everything is said to Ion.** Coughs, sighs and a lone "hm" get no reply. Ion once heard "Thanks." and answered "You said 'fix'".
- **Ion can hear itself.** On the iPhone, Ion's own words came back as the user's, and an echoed "Yes." started a lookup. (Open.)
- **The user switches language, and so does the transcriber.** A yes in Swiss German is still a yes.

## 5. A yes must be the user's own

Voice makes consent easy to fake by accident: a misheard word, an echo, or "go ahead" meant as "keep talking".

- **Check the words, not the model's reading of them.** One morning the voice model took "Nono.", "Běr." and an unrelated "yeah" as answers. Tools that act on a yes check the user's own recent words themselves.
- **A yes only answers a question that was actually heard.** Ion was cut off at "There's an open…", the user said "Go ahead", and that approved a decision they never heard. (Open.)
- **Ask only when it leaves the room.** Local work needs no question; sending, pushing, publishing, paying and deleting do. Thirty approval prompts in one call ended with "Put yourself on autonomous. This is ridiculous." Every needless question spends the trust the real ones need.
- **Enforce a rule where the action happens, not in one path to it.** A change Ion said could only be merged on screen was merged by voice ten minutes later through a general task. (Open.)
- **When a check can't decide, it says no.**

## 6. The headphones are shared, and Ion is a guest

AirPods belong to calls, music and other devices first. On Apple devices, playing a sound is what pulls them over.

- **Every sound is a claim on the AirPods.** The Mac greeted the user each time the AirPods came back, which pulled them away from a phone call with Ion every few seconds. Follow Apple's routing; never fight it.
- **Calls come first.** During a Meet, Ion transcribed the meeting and opened conversations on stem presses meant for Meet's mute. While another app has the mic, Ion steps aside completely.
- **One Ion speaks at a time.** Deciding where updates go in several places, from different signals, sent them to a phone page nobody was talking to. There's one answer to "where is Ion right now", and everything follows it.
- **The phone is a walkie-talkie for the Mac.** When the AirPods can reach the Mac, Ion is on the Mac, even mid-call on the phone. The phone only relays for the Mac when the Mac is out of reach.
- **A call Ion can't hear is over.** iOS turns a web page's mic off when the phone locks, and the phone call with Ion used to sit there looking open: deaf on the phone, with the Mac standing by and updates going to a page nobody could read. When a device can't listen any more, end the call, give the ear back, and say why next time the user looks.
- **Hardware is noisy.** Headsets are reported twice, arrive in halves, and send the same stem press by different paths depending on the mode. Debounce, listen on every path, log the raw events.
- **Try it on the real device, in a real day.** A chime on the phone silenced the mic and Ion's voice through a WebKit bug. The phone talked to a test copy of Ion all morning and gave wrong answers. Neither showed up in tests.
- **What the mic hears stays private.** The wake phrase is heard on the Mac and nothing leaves it until "Hey Ion". Saving audio is off, because the mic picks up whoever is nearby.

## 7. The work happens elsewhere

The user talks; the work runs in the background, in tasks they never see.

- **Questions get answered in the same turn.** A quick question is a read-only lookup, not a task. It's still slower than a question asked out loud should be.
- **Tasks can't hear the conversation.** Whatever a task needs goes into its instructions word for word. Work that depends on a running task goes to that task, not a second one that races it.
- **Talk before the big change.** Small, clear work just gets done. When the way forward is open, a task comes back with options and trade-offs instead of picking one and building it.
- **Say what's true about the machinery, or say nothing.** Ion said tasks were "queued" while they all ran in parallel.
- **Ion knows what it can do.** It guessed wrong about its own skills, and said it couldn't read LinkedIn with a LinkedIn skill installed. It answers from what's installed and connected, believes the user when they say a service is connected, and offers the way that works instead of "I can't".
- **One pilot per task.** Either Ion or the user has a task, never both, and the reply says who has it now: "Your controls." "My controls."
- **The screen is a workbench, not the stage.** Computer use is on screen only and look-only by default. Tasks use tools, scripts and connectors, not clicks.
- **A restart never cuts the user off.** Ion improves itself while running, so restarts are routine. They wait for work and conversations to finish, and a broken change never replaces a working Ion.

## 8. Learn from the real conversations

- **Rules come from what happened.** Each rule in Ion's voice instructions came from a real conversation, and the evals replay recorded ones against new instructions.
- **Numbers are automatic; judgement is a person's.** Filing every rule hit as an improvement filled the list with wording slips and missed what mattered. Ion keeps the numbers; a person starts the review that finds what went wrong.
- **One item per problem, and the user's no stands.** The same problem in ten conversations is one item with ten pieces of evidence. A parked or declined item stays quiet.
