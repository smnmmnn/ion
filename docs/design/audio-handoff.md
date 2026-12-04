# Audio handoff: which device is Ion

Status: phase 1 built (4 Dec 2026). Phases 2 and 3 open.

## What went wrong
On 4 Dec, Ion fought for the AirPods twice in one morning:
- **Phone:** Talk on the iPhone stayed silent. Each time the AirPods came back to the Mac, the Mac ear greeted the user, and that sound pulled them away from the phone again ([ADR 0070](../adr/0070-mac-ear-stands-by-for-the-phone.md)).
- **Google Meet on the Mac:** as the AirPods connected, Ion greeted the user. During the call its wake listener transcribed the meeting, and stem presses meant for Meet's mute opened Ion conversations. The AirPods dropped a bud, came back, then disconnected ([ADR 0071](../adr/0071-ion-steps-aside-for-calls.md)).

Both times Ion treated AirPods going in as "talk to Ion" and made sound to claim them.

## Principles
1. **Only the user starts Ion, and only on purpose:** "Hey Ion", a stem press, Talk on the phone, the Mac shortcut. AirPods going in is not a request: it may be for a call or for music. No greeting, no sound.
2. **Follow Apple's routing, never fight it.** macOS and iOS decide where the AirPods are. Ion listens wherever they are, and never plays a sound to claim them: on Apple devices a sound is what moves them.
3. **Calls come first.** While another app uses the mic, Ion on that device is fully quiet: no wake listening, the stem belongs to the call, updates wait.
4. **One Ion speaks at a time.** ion-core is the one place both surfaces report to, so it decides which is live. The phone holds it only during a call with Ion.
5. **Updates go where you are:** spoken at the next gap where the AirPods are, held during a call, a notification when the AirPods are on neither device.

"Am I at the Mac?" needs no extra trigger: AirPods on the Mac and the mic free is enough. Whether the Mac is unlocked doesn't matter, so the Mac's AirPods keep reaching Ion when you walk away from the desk.

## Phases
1. **Stop the harm (built).** No greeting or sound on connect, and a 10 s hold before updates. The Mac ear steps aside while another app has the mic. Phone stand-by only during a phone call.
2. **Routing.** ion-core keeps one record of where Ion is live (Mac, phone, nowhere) and sends updates there or to a notification. Today, an open phone page gets updates even when the AirPods are on the Mac. The menu bar and the phone page show where Ion is.
3. **Edge cases, tried on real devices.** Mac asleep or locked with AirPods on it. AirPods shared with someone else. Going from a call straight into "Hey Ion". A phone call (cellular) while the Mac has the AirPods.
