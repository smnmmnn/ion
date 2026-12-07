# Audio handoff: which device is Ion

Status: phases 1 and 2 built (4 Dec 2026). Phase 3 open.

## What went wrong
On 4 Dec, Ion fought for the AirPods twice in one morning:
- **Phone:** Talk on the iPhone stayed silent. Each time the AirPods came back to the Mac, the Mac ear greeted the user, and that sound pulled them away from the phone again.
- **Google Meet on the Mac:** as the AirPods connected, Ion greeted the user. During the call its wake listener transcribed the meeting, and stem presses meant for Meet's mute opened Ion conversations. The AirPods dropped a bud, came back, then disconnected.

Both times Ion treated AirPods going in as "talk to Ion" and made sound to claim them.

## Principles
1. **Only the user starts Ion, and only on purpose:** "Hey Ion", a stem press, Talk on the phone, the Mac shortcut. AirPods going in is not a request: it may be for a call or for music. No greeting, no sound.
2. **Follow Apple's routing, never fight it.** macOS and iOS decide where the AirPods are. Ion listens wherever they are, and never plays a sound to claim them: on Apple devices a sound is what moves them.
3. **Calls come first.** While another app uses the mic, Ion on that device is fully quiet: no wake listening, the stem belongs to the call, updates wait.
4. **One Ion speaks at a time, and the Mac comes first.** ion-core is the one place both surfaces report to, so it decides which is live. The phone is a relay for the Mac, like a walkie-talkie: it holds Ion only during a call with Ion while the AirPods aren't on the Mac.
5. **AirPods in means work, out means work stops.** Updates are spoken at the next gap on the device the AirPods are on, and held during a call. When the AirPods are on neither device, updates wait in the queue: no notifications unless you turned them on. When you're back, Ion catches you up in one short briefing, not a string of chimes. Built on the Mac: [update queue](update-queue.md#coming-back).
6. **Putting the AirPods in is a choice to work, not a request to talk now.** The briefing is queued, not spoken straight away. It waits out the first 10 s and any call, so it never lands in a Meet you're joining. On the phone, the same moment is starting a call with Ion.

"Am I at the Mac?" needs no extra trigger: AirPods on the Mac and the mic free is enough. Whether the Mac is unlocked doesn't matter, so the Mac's AirPods keep reaching Ion when you walk away from the desk.

## Phases
1. **Stop the harm (built).** No greeting or sound on connect, and a 10 s hold before updates. The Mac ear steps aside while another app has the mic. Phone stand-by only during a phone call.
2. **Routing (built).** ion-core keeps one record of where Ion is: the Mac when its AirPods are on it, else the phone during a call with Ion, else nowhere. If the AirPods move to the Mac during a phone call, the Mac takes over: the phone call ends, the Mac stops standing by, and updates go to the Mac (since 7 Dec 2026). Updates go there or wait. Coming from nowhere to the Mac or a phone call is an arrival and gets the briefing. The phone page says where Ion is; the Mac's menu bar already shows it (a phone icon during a phone call, a waveform with AirPods, a crossed-out waveform without).
   - Tried on 4 Dec: with the AirPods on the Mac, starting a call on the phone page doesn't move them to the iPhone, even with the Mac holding nothing. The call ran on the iPhone's speaker and mic and heard Ion's own voice back. So Talk on the phone refuses while the AirPods are on the Mac and points you there; the phone is Ion when the AirPods are with it.
3. **Edge cases, tried on real devices.** Mac asleep or locked with AirPods on it. AirPods shared with someone else. Going from a call straight into "Hey Ion". A phone call (cellular) while the Mac has the AirPods.
