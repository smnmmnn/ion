# Ion on your phone (prototype)

Status: prototype, built 3 Dec 2026 from [the iPhone proposal](iphone-handoff.md). Off by default.

Talk or type to Ion from your iPhone while the Mac stays at home and does the work. You can start a task, ask how it's going, change it, answer its yes-or-no questions, and get a notification when it finishes or needs you. It's a web page served by your Mac over your private [Tailscale](https://tailscale.com) network, added to the Home Screen. It isn't an app.

## What you need

- **Tailscale** on the Mac and on the iPhone, signed in to the same account. Free for personal use. Nothing is opened to the internet: only your own devices on your tailnet can reach the page.
- **iOS 16.4 or later**, with Ion added to the Home Screen. iOS only allows notifications from web pages added there.
- **A Mac that stays awake** at home (see [Keeping the Mac reachable](#keeping-the-mac-reachable)).
- `OPENAI_API_KEY` in `ion-core/.env`, as for the Mac ear.

## Turn it on

1. Install Tailscale on the Mac (Mac App Store or tailscale.com/download) and sign in. Install it on the iPhone and sign in with the same account.
2. On the Mac, in the Ion folder:

   ```bash
   ./ion phone on
   ```

   This checks that Tailscale is connected and that Funnel is off. It adds `ION_PHONE=1` to `ion-core/.env` and restarts ion-core (it waits if Ion is busy). Then it runs `tailscale serve`, which gives the page an HTTPS address on your tailnet only, and prints a pairing link like `https://your-mac.your-tailnet.ts.net/#pair=…`.
3. Get that link to the iPhone (AirDrop is easiest) and open it in Safari with Tailscale on. Then tap **Share → Add to Home Screen** and open Ion from the Home Screen.
4. Optional: notifications. They are off by default, because AirPods out means work stops (see [Notifications](#notifications)). To turn them on, add `ION_PHONE_PUSH=1` to `ion-core/.env`. Then, in the Home Screen app, tap **Turn on notifications**, allow them, and tap **Send a test**.

The pairing code sits in the part of the link after `#`, which browsers never send to a server. Treat the link like a password. `./ion phone rotate` makes a new code and signs out every paired phone at once.

Other commands: `./ion phone status` (is the page up, Tailscale state, Funnel warning, sleep setting), `./ion phone pair` (print the link again), `./ion phone off` (take the page off the tailnet).

## Using it

- **Talk:** tap Talk, allow the microphone, and speak as you would to the Mac ear. Tap Stop when you're done, or say goodbye. Keep Ion open while you talk: locking the phone or switching apps ends the call (see [Talking with the phone locked](#talking-with-the-phone-locked)).
  - Your AirPods have to be with the iPhone. iOS doesn't move them from the Mac for a web page's call, so while they're on the Mac, Talk doesn't start a call: the page says to say "Hey Ion" on the Mac, or to switch the AirPods to the iPhone in Control Center first. Typing still works.
- **Type:** the text box sends to the same conversation. That helps on a train, or when Ion asks for a yes and you'd rather type it.
- **Tasks:** the list shows what's running and what needs you. A task that's waiting for an answer has **Yes** and **No** buttons. A tap counts as your answer (logged as "tapped on the phone").
- **Updates:** they go where Ion is ([audio handoff](design/audio-handoff.md)). The Mac always comes first: when your AirPods are on it, that's the Mac. Otherwise, during a call with Ion on the phone, it's the phone, or nowhere, and then updates wait. The phone is a relay for the Mac, like a walkie-talkie. An open page with no call doesn't get them: the line under the header says where Ion is, or how many updates are waiting. They follow the same rules as on the Mac ([update queue](design/update-queue.md)): never over you or over Ion's own answer, and your request comes first.
  - Starting a call after being away counts as coming back: Ion catches you up in one briefing after your first words, as the Mac does when the AirPods go in.
  - During a call, Ion says an update at the next gap. If the voice model refuses the update because it's already replying, or no reply starts within 10 seconds, or the voice connection drops, the update goes back to the front of the queue and is said at the next gap.
  - The phone page plays no chime: on iOS, the audio it needed silenced the microphone and Ion's voice.
  - When the phone isn't connected and the Mac has no AirPods, updates wait in the queue until you're back. Only if you turned notifications on do you get one instead.
- **The Mac stands by during a phone call:** from Talk (or a typed message) until the call ends, the Mac ear lets go of the microphone and makes no sound, so it never pulls the AirPods away from the iPhone. Its menu bar icon shows a phone. If the AirPods move back to the Mac during the call, the Mac takes over: the phone call ends after the current reply and the Mac listens again. With the page open but no call, "Hey Ion" still works on the Mac ([audio handoff](design/audio-handoff.md)).

The phone gets the same voice, instructions, tools and autonomy as the Mac, with one note added: you can't see the Mac's screen. So "my controls" (`give_controls`) and `open_on_mac` are switched off from the phone. If you ask to see a task there, Ion tells you to say "my controls" once you're at the Mac.

## Talking with the phone locked

**It doesn't work, and can't with a web page.** iOS pauses a Home Screen web app as soon as the screen locks or you switch to another app, and turns its microphone off. A web page can't ask for more: background audio, CallKit (calls on the lock screen), PushKit and Siri are only for native apps from the App Store or Xcode.

So the page is honest about it:
- **While you talk**, a line above the Talk button says to keep Ion open.
- **When the phone locks or you leave Ion**, the call ends straight away instead of hanging there deaf. The Mac ear stops standing by, so "Hey Ion" works there again, and updates wait in the queue (or come as notifications, if you turned them on) instead of going to a page you can't see.
- **When you come back**, the conversation says the call ended because the phone locked, and Tap Talk carries on. Starting a new call after being away catches you up in one briefing, as usual.
- **If something else takes the microphone** (a phone call, Siri), the call ends the same way and says so.

### Talk from the Action button or Lock Screen

The quickest way back in is a Shortcut that opens Ion and starts Talk. iOS still asks you to unlock (Face ID) before it opens the page.

1. On the Mac, run `./ion phone pair`. Under the pairing link it prints a **Talk link**: the same link with `&talk` at the end. AirDrop or copy it to the iPhone.
2. On the iPhone, open **Shortcuts → +**, add **Open URLs**, paste the Talk link, and name the shortcut "Talk to Ion".
3. Put it where you can reach it: **Settings → Action Button → Shortcut**, or a Lock Screen or Control Center control (**Customize → Add a Control → Shortcut**). "Hey Siri, Talk to Ion" runs it too.

The Shortcut opens Ion in Safari, not the Home Screen app (iOS gives Shortcuts no way to open a Home Screen web app), which is why the Talk link carries the pairing code. Treat the Shortcut like the pairing link: `./ion phone rotate` makes it stop working, and then you make it again with the new link. Once the page opens, it takes `talk` out of the address, so a reload doesn't start a second call. If iOS doesn't let Ion's voice play until a tap, the page says "Tap anywhere to hear Ion."

A native iPhone app could do more: keep a call going with the phone locked (CallKit and background audio, with the orange dot and a call on the lock screen), and start Talk from Siri without unlocking. That's step 4, "pocket mode", in [the iPhone proposal](iphone-handoff.md), worked out in [Talking with the iPhone locked](design/locked-talk.md). It isn't built.

## Notifications

**Off unless you turn them on** (`ION_PHONE_PUSH=1`). Taking the AirPods out means work stops: what happens meanwhile waits in the queue, and when you put them back in, Ion catches you up in one short briefing ([update queue](design/update-queue.md#coming-back)). Notifications are for when you'd rather be reached anyway.

They use Web Push, which iOS supports for Home Screen web apps. The Mac makes its own signing key (VAPID) in `~/.ion/phone-push.json` and sends through Apple's push service. **No account, app or third-party service is needed**, and the message is end-to-end encrypted to your phone, so Apple can't read it.

You get one when:
- a task finishes, fails or is cancelled ("The login fix is done."), and
- a task needs a yes or no ("Ion needs a yes or no: the login fix is waiting for you.").

Safety checks:
- **Only when you're away:** no notification while the phone page is connected (you hear it there), or while AirPods are connected to the Mac (you hear it there).
- **Little on the lock screen:** a notification names the task, never its result and never the command it wants to run. `ION_PHONE_PUSH_DETAIL=generic` leaves out the task name too.
- **Only real push services:** subscriptions must point at Apple's, Google's, Mozilla's or Microsoft's push servers over HTTPS. Anything else is refused, so a stolen pairing code can't make the Mac send requests to other hosts.
- **Capped:** at most 6 a minute, at most 5 subscribed devices. Devices the push service says are gone are dropped.
- **On switch:** `ION_PHONE_PUSH=1`.

## Keeping the Mac reachable

The phone can only reach Ion while the Mac is awake, online and running Tailscale.

- With phone mode on, ion-core runs `caffeinate -i` for as long as it runs. This stops idle sleep but lets the display sleep. `ION_PHONE_AWAKE=0` turns that off.
- **A MacBook still sleeps when you close the lid**, unless it's on power with an external display connected. Leave it open (the display sleeps by itself), or use a Mac mini.
- Keep it plugged in. `caffeinate` doesn't stop sleep when the battery runs low.
- Tailscale should start at login (its default), and so does ion-core (the launchd agent from `./ion`).
- There's no safe way to wake a sleeping Mac over Tailscale. Wake on LAN needs a device on the home network, and "Wake for network access" doesn't work through Tailscale. Plan on keeping it awake.
- `./ion phone status` shows the sleep setting and what is keeping the Mac awake.

## How it's built

- **ion-core** listens on `127.0.0.1:7812` (`ION_PHONE_PORT`) for the phone, next to its usual `127.0.0.1:7811`. Both are loopback only. `tailscale serve` is the only way in from the phone, and it accepts only tailnet traffic. Funnel (public) is refused by `./ion phone`.
- **Two keys:** every `/phone/*` request needs the phone token (`~/.ion/phone-token`). That is a different token from the ear's, and ion-core's own API isn't reachable through the phone port. With `ION_PHONE_TAILNET_USER=you@example.com`, requests must also come from that Tailscale login (from the header Tailscale Serve adds).
- **Voice:** as with the Mac ear, ion-core mints a 10-minute OpenAI token. The page talks to OpenAI Realtime over WebRTC with it, so audio goes from the phone straight to OpenAI. Tool calls come back to ion-core through `/phone/tool`.
- **Files:** the page lives in `ion-core/phone/`, the bridge in `ion-core/src/phone.ts`, push in `ion-core/src/push.ts`, and the command in `ion` (`phone`).

### When the connection drops

Tailscale drops for a moment when the phone switches between Wi-Fi and mobile data, or walks out of range.

- **Locking the phone:** the page closes its link to the Mac when it's hidden, so updates wait instead of going to a page iOS has paused, and it reconnects when you're back.
- **Dropped events:** the Mac sends a heartbeat every 15 seconds. If the page hears nothing for 45 seconds, it treats the link as dead and reconnects, waiting 1, 2, 4, up to 15 seconds between tries. It also reconnects straight away when the page comes back to the front, the phone goes back online, or the app is reopened. After reconnecting it re-sends its push subscription and refreshes the task list.
- **A short drop isn't the end:** ion-core waits 20 seconds before it treats the phone as gone. In that time the conversation stays open, and updates wait in the queue instead of going to the Mac. After 20 seconds the conversation ends and updates go back to the Mac or to notifications.
- **Nothing you said is lost:** what you say and hear is sent to the Mac in order, and kept on the phone while the Mac can't be reached (up to 10 minutes or 200 lines).
- **The voice keeps going:** voice goes from the phone straight to OpenAI, not through Tailscale. A WebRTC connection that drops is given 5 seconds to recover before the conversation stops.
- **Double taps:** a second tap on Talk while one is starting does nothing, and ending an old conversation late never ends the new one.

### Logs

The bridge logs event names, ids and push status codes: never tokens, audio, SDP, push contents or IP addresses.

What the page reports, so problems on the phone show up in the Mac's log (`phone.<name>`):
- `announce_spoken` (with how long it took), `announce_shown`, `announce_failed` (with why)
- `audio_blocked` and `audio_unblocked` (iOS didn't let Ion's voice play until a tap), `mic_error`, `voice_error` (including a call that hasn't connected after 10 s, with its connection states), `voice_dropped`
- `voice_connected` (how long the call took to connect) and `speech_heard` (the first time the voice model heard you speak in a call)
- `call_backgrounded`: the phone locked or you left Ion during a call, so the page ended it (`reason` is `talking` or `typing`, `ms` is how long the call had run). A microphone that iOS took away mid-call is logged as `mic_error`.
- `events_reconnected` (how long the link was down), `push_error`

From ion-core itself: `phone.dropped`, `phone.reconnected`, `phone.disconnected`, `phone.session.continued`, `phone.session.end_ignored`, and for notifications `phone.push.sent`, `phone.push.refused` (with the push service's reason, such as `BadJwtToken`), `phone.push.error` (network errors), `phone.push.skipped` (page open or AirPods on) and `phone.push.undelivered`. A push service that's busy (429, 5xx) or unreachable is tried twice more, after 1 and 4 seconds. **Send a test** says why a notification wasn't delivered.

If the transcription hint comes back as your words (Whisper does this with silence: "Hey Ion. Ion, Claude, Claude Code, …"), it's logged as `said.noise` and doesn't count as something you said, as on the Mac. What you say and hear goes into the session log, as it does on the Mac (marked `"from": "phone"`, redacted as usual), because the spoken-yes check and [self-review](self-review.md) read it.

### Transcripts

Each phone conversation is also kept in `~/Documents/Ion/PhoneTranscripts` (`ION_PHONE_TRANSCRIPTS`), so it survives a temporary Ion home and can be read later, for example by a Claude Code session. The file is the same JSON Lines session log, named by the time the conversation started (`2026-12-04T08-28-31-oesu.jsonl`, in UTC), and it's written line by line as you talk. Conversations through the Mac ear aren't copied there.

- The folder is made when ion-core starts with phone mode on, if it's missing.
- At start, phone sessions in the Ion home that the folder doesn't have yet are copied in, and a copy that has since grown gets the new lines added. A file is never overwritten: a new conversation whose name is taken gets a `-2` suffix, and at start a copy that differs from its session is left as it is (counted as `kept` in the `phone.transcripts` log line).
- If a line can't be written (the folder was moved, the disk was full), the error is logged as `phone.transcript_error` and the copy catches up from the session log with the next line, so it doesn't stop partway.
- If ion-core restarts while you're still talking, what you say next goes into a new phone session whose first line names the old one (`"continues"`).
- At start, ion-core checks it can write the folder. If it can't, it logs `phone.transcripts_error` with the reason. macOS may ask before an app run by launchd writes to Documents: if you see `EPERM` there, allow it in System Settings → Privacy & Security → Files and Folders, or set `ION_PHONE_TRANSCRIPTS` to another folder.
- Only text is kept, never audio. `ION_PHONE_TRANSCRIPTS=0` turns it off.

## Settings

All go in `ion-core/.env`:

| Setting | Default | What it does |
|---|---|---|
| `ION_PHONE` | off | `1` serves the phone page (loopback only) |
| `ION_PHONE_PORT` | `7812` | its port |
| `ION_PHONE_AWAKE` | on | `0` lets the Mac idle-sleep |
| `ION_PHONE_PUSH` | off | `1` turns notifications on |
| `ION_PHONE_PUSH_DETAIL` | `title` | `generic` leaves task names off notifications |
| `ION_PHONE_PUSH_CONTACT` | `mailto:ion@example.com` | contact sent to the push service in the VAPID key's claim |
| `ION_PHONE_TAILNET_USER` | none | only accept this Tailscale login |
| `ION_PHONE_TRANSCRIPTS` | `~/Documents/Ion/PhoneTranscripts` | where phone conversations are kept; `0` turns it off |
| `ION_PHONE_PUSH_HOSTS` | none | extra push hosts, for tests (an `http` host must be loopback) |

## Tested

On 3 Dec 2026, a second ion-core from the branch ran with a temporary home and ports, so the live Ion wasn't touched:
- A scripted phone started a task, read its status, changed it mid-run, and closed the page ("pocketed"). It got an encrypted, signed notification for a yes-or-no question, answered no with a tap, and got a second notification when the task finished. The file ended up saying "hello from the phone", and the push was declined as asked. A local stand-in push service decrypted both notifications.
- The real page, in Chrome on the Mac: a typed question went to the real Realtime model over WebRTC. The model called `get_task` through the bridge and answered from the live task list. Updates queued while the phone was away showed up as soon as it connected.
- On 4 Dec 2026, Tailscale was installed and signed in on the Mac and the iPhone (same login). Both showed online, and `tailscale ping` reached the iPhone directly over the home network in 69 ms. A second ion-core from the branch ran with a temporary home and ports, plus `ION_PHONE_TAILNET_USER`. On loopback, the phone page loaded, `/phone/*` refused a missing token, a missing Tailscale login header and the wrong login, and with both it returned the task list, the push key and a Realtime session token. The ear's API isn't served on the phone port.
- Blocked there: `tailscale serve` stopped with "Serve is not enabled on your tailnet" and waited for someone to approve it in the Tailscale admin console. `./ion phone on` sends that output to `/dev/null`, so it would hang with no message.
- Later that morning, the iPhone used Ion over the tailnet for about 25 minutes: voice in and out, tasks, a LinkedIn check, yes-or-no answers by voice, and a push subscription from Apple's push service. No notification has been sent to the iPhone yet, not even a test.
- What that session showed, and what's fixed since: updates the voice model refused were lost on the phone (the f38 fix covered only the Mac ear); the chime played as the update arrived, not when Ion spoke it; a double start ended the new conversation; the transcript copy stopped partway; the transcription hint came back as the user's words three times.
- Still to check on the iPhone: the fixes above, a real notification (Apple accepting the VAPID contact), Ion's voice playing in a typed conversation, and reconnecting after switching from Wi-Fi to mobile data.

## Known limits

- **One conversation at a time.** The Mac has Ion whenever its AirPods are on it; during a phone call without them the Mac ear stands by.
- **No talking with the phone locked, no "hey Ion" and no pocket listening.** iOS turns the page's microphone off when the screen locks or you switch apps, and the call ends ([details](#talking-with-the-phone-locked)). Notifications cover that gap: tap one to open Ion, or use the Talk Shortcut.
- **The pairing code is kept per app.** Safari and the Home Screen app keep separate storage. If the Home Screen app asks for a code, paste the link or code into it.
- If the Mac sleeps or Tailscale drops, the page says "Mac unreachable".

What still needs hardening, and in which order: [Proposal: hardening the phone handoff](phone-hardening.md).
