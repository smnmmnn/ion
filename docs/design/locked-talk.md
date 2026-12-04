# Proposal: talking to Ion with the iPhone locked

Status: research and plan, 4 Dec 2026. Nothing here is built. Follows [Ion on your phone](../phone.md#talking-with-the-phone-locked), which ends the call when the phone locks, and the "pocket mode" step of [the iPhone proposal](../iphone-handoff.md).

## Short answer

- **The web page can't do it, at all.** iOS mutes a Home Screen web app's microphone as soon as the screen locks or another app is in front. A web page can't ask for more time, and nothing in Safari changes that.
- **A native iPhone app can, if the conversation starts while you're using the phone.** An app with the audio background mode, or one that runs the conversation as a call (LiveCommunicationKit, Apple's successor to CallKit), keeps the mic and Ion's voice going after you lock the phone. This is the normal way voice-call apps work, and it's the fix for "I started talking, locked the phone, and Ion stopped hearing me".
- **Starting a conversation from a locked phone, without unlocking, is the uncertain part.** Every route Apple offers has reports both ways (details below). Each one needs a test on the real iPhone before we build on it.
- **Recommended:** first, a 30-minute test of a Siri Shortcut on the locked phone (no code). Then a small native app that runs Ion as a call, started from the app, the Action button or "Hey Siri". Only after that, consider Push to Talk for starting and replying from the lock screen.

## What iOS allows, as of iOS 26

| Route | Keeps talking after you lock | Starts from a locked phone | Confidence | Notes |
|---|---|---|---|---|
| Home Screen web page (today) | No | No | High | Mic muted while hidden ([WebKit 226620](https://bugs.webkit.org/show_bug.cgi?id=226620), [Apple forums 774239](https://developer.apple.com/forums/thread/774239)). |
| Native app, audio background mode | Yes, if the audio session was started in the foreground | No | High | Apple's engineers: "ONLY activate your audio session in the foreground" ([826462](https://developer.apple.com/forums/thread/826462)). One report of iOS 26.5 killing a recording app after about 50 s in the background, cause unconfirmed. |
| Native app, call (LiveCommunicationKit or CallKit), audio + VoIP background modes | Yes, and the lock screen shows the call with End and Mute | Unclear: starting a call from Siri or an App Intent while locked often asks to unlock first ([766125](https://developer.apple.com/forums/thread/766125), [734253](https://developer.apple.com/forums/thread/734253)) | High for keeping it going, low for the locked start | [WWDC26 "Create live communication experiences"](https://developer.apple.com/videos/play/wwdc2026/226/): "To continue conversations when the app is backgrounded or the device is locked, my app registers for the Audio and Voice over IP background modes." Apple says CallKit is meant for real calls; a personal build isn't reviewed, an App Store one would be. |
| Native app, Push to Talk framework | Yes | Yes, from the system Push to Talk UI on the lock screen, once a channel was joined in the foreground. The system activates the audio session for the app, "even if the app is in the background". The Action button route is unconfirmed. | Medium | [Creating a Push to Talk app](https://developer.apple.com/documentation/pushtotalk/creating-a-push-to-talk-app). Built for talking to groups of people. Half duplex by default; full duplex exists. Needs the Push to Talk capability, push notifications and the paid developer program. Also the only route that lets the Mac push Ion's voice to a locked phone. |
| App Intent with AudioRecordingIntent (iOS 18+) | Yes, with a Live Activity running | Reported not to work: "Session activation failed" on the lock screen, "Target is not foreground" ([836958](https://developer.apple.com/forums/thread/836958), [815725](https://developer.apple.com/forums/thread/815725)) | Medium | Meant for recorders. Not recommended. |
| Siri Shortcut: Dictate Text → ask the Mac → Speak Text | One question and answer per run, no live conversation | Maybe: "Allow Running When Locked" exists, but dictation has asked for an unlock in some reports ([Apple guide](https://support.apple.com/guide/shortcuts/apd07c25bb38/ios), [Apple discussions](https://discussions.apple.com/thread/256072200)) | Low until tested | No app needed. Siri reads Ion's answer in Siri's voice. |

"Hey Ion" while locked, a wake word always listening, stays out of reach: no third-party app gets Siri's low-power, always-on wake word ([iPhone proposal](../iphone-handoff.md), point 6).

## Security requirements

On the lock screen, anyone holding the phone can press the side button and talk to Siri, and Ion can start Claude Code tasks on the Mac and approve things that leave the room. So talking from a locked phone needs rules of its own, enforced by ion-core, not by the phone ([principle: enforce a rule where the action happens](../design-principles.md)).

1. **Trust follows how the call started.** A call you started on an unlocked phone (Face ID) is yours for as long as it lasts, even after the screen locks, like a phone call. A call started from the lock screen is *limited* until you unlock once.
2. **A limited call can ask, look things up and start or check tasks.** It can't answer yes to anything that sends, pushes, publishes, pays or deletes, or change autonomy. Ion says "Unlock your phone to approve that", and the question waits in the queue as usual.
3. **A separate, narrower credential for the lock screen.** A second token, which ion-core only accepts for limited calls, stored in the Keychain as "after first unlock, this device only" (works locked, not after a restart until you unlock once, never synced to iCloud). `./ion phone rotate` revokes it with the rest.
4. **No hot mic by accident.** The mic opens only after an explicit start: a tap, the Action button or Siri. iOS always shows it (orange dot, call screen or Live Activity). A call ends by itself after 3 minutes with nothing said, and when the AirPods come out ("AirPods out means work stops").
5. **Nothing new on the network.** Same as the page: Tailscale only, Funnel refused, a 10-minute OpenAI token per call, voice straight to OpenAI, no audio stored.
6. **Logged so it can be checked.** Every tool call from the phone carries `locked: true` or `false` and how the call started, so [self-review](../self-review.md) can see what a locked phone was used for.

## Options, effort and risks

Estimates are focused work with Claude Code, plus your time testing on the iPhone.

### 1. Siri Shortcut "Ask Ion" (no app)

You say "Hey Siri, ask Ion" and then your question; Siri reads Ion's answer. A new `/phone/ask` endpoint takes the text, runs one turn with Ion's usual instructions and tools, and returns the answer.

- **Effort:** a 30-minute manual test first (a Shortcut that dictates and speaks a fixed answer, run on the locked phone). If that works: 1–2 days to build the endpoint, the limited-call rules above, a Shortcut recipe, tests and docs.
- **Gets you:** a question or a quick instruction with the phone locked, one turn at a time.
- **Risks:** iOS may still ask to unlock for dictation; no interrupting and no back-and-forth; answers in Siri's voice; 2–5 s wait per answer; Tailscale must be connected on the phone.

### 2. Native iPhone app, Ion as a call (recommended next step)

A small SwiftUI app that talks to the same `/phone/*` bridge the page uses. It reuses the Mac ear's Realtime client and core link (plain Foundation and AVFoundation, no Mac-only code), with a new iOS audio layer (`AVAudioSession`, voice chat mode, AirPods routing). The conversation runs as a LiveCommunicationKit call with the audio and VoIP background modes. It can be started from the app, a Lock Screen or Control Center control, the Action button, or "Hey Siri, talk to Ion".

- **Effort:** 2–3 weeks to a version you use every day. Roughly: app shell, pairing and Keychain (2–3 days); audio session, Realtime and routing (4–6 days); call integration, interruptions and AirPods handoff with the Mac (3–4 days); App Intents for Siri, Action button and controls (2 days); limited-call rules in ion-core, tests and docs (2–3 days).
- **Needs:** the full Xcode on this Mac (only the command-line tools are installed now), and an Apple Developer Program membership ($99 a year). Without it, a free account works only with reinstalling every 7 days, and without push. The app runs on your phone only, installed from Xcode or TestFlight, never on the App Store.
- **Gets you:** start talking on the phone, lock it, keep talking; the lock screen shows the call with End and Mute.
- **Risks:** starting from the locked screen may need Face ID (then it's one glance, not hands-free); a real phone call interrupts Ion; Apple says the call APIs are for real calls, so an App Store release could be refused; the iOS 26.5 background-kill report; battery while a call is open.

### 3. Push to Talk, on top of option 2

The app joins one "Ion" channel once. After that, the system's Push to Talk button on the lock screen opens the mic with the phone locked, and ion-core can push Ion's reply or an update to the locked phone as an incoming transmission.

- **Effort:** another 1–2 weeks, including an APNs key, which would be Ion's first credential of its own.
- **Gets you:** talk and hear updates without unlocking, the closest thing to a walkie-talkie with Ion.
- **Risks:** built for groups of people, half duplex by default; the Action button route is unconfirmed; AirPods stem presses aren't a documented trigger; more moving parts and the strongest need for the security rules above.

### Not recommended

- **AudioRecordingIntent:** reports say it can't start recording from the lock screen, and it's meant for recorders.
- **Keeping the web page:** no route exists, so the page's job stays: end the call cleanly and say why (built on this branch).

## Plan

1. **Test on the iPhone (30 min, no code).** A Shortcut with Dictate Text then Speak Text, "Allow Running When Locked" on, run from the locked phone with "Hey Siri". If it runs without asking to unlock, build option 1, because it's cheap and useful while option 2 is built.
2. **Decide on the developer account and install Xcode.** That's the gate for options 2 and 3.
3. **Build a spike of option 2 (2–3 days) and test the three unknowns on the real iPhone before building the rest:** keeps talking after locking for 10 minutes; starts from the Action button and from "Hey Siri" while locked (with or without Face ID); survives a real phone call and moving the AirPods to the Mac.
4. **Then build option 2 fully**, with the security rules. Update [Ion on your phone](../phone.md) and the [principles](../design-principles.md).
5. **Consider option 3** only if the locked start in step 3 needs Face ID and that turns out to matter day to day.
