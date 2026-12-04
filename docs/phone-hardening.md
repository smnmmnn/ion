# Proposal: hardening the phone handoff

Status: proposal, written 4 Dec 2026 from the code at `fa083d7` and the iPhone tests in [Ion on your phone](phone.md#tested). Nothing here is built yet.

The phone prototype works: about 25 minutes of real use on 4 Dec, with fixes since for lost updates, double starts and transcript gaps. This page lists what can still go wrong, and what to change, in order. Each finding names the code it comes from.

## TL;DR

- **The phone token is as strong as your voice.** Whoever holds it can start tasks, say "yes" to risky steps (typed text counts as your words), and approve decisions with a tap. So it needs the care of a password: one per device, revocable, and never left in browser history.
- **Five real bugs to fix first:**
  1. A "yes" said into a dropped connection can arrive up to 10 minutes later and count as fresh.
  2. While the phone is active, a "yes" heard by the Mac ear at home counts as your answer on the phone.
  3. After ion-core restarts, decision ids start again at `d1`, so a stale Yes tap can approve a different question.
  4. `./ion phone rotate` signs phones out but leaves their notifications on, so a lost phone still gets them.
  5. A request that hangs (Tailscale black-holed) blocks the outbox for good, and a tool call that hangs leaves the voice silent.
- **A pocketed phone can look connected.** ion-core decides "phone page open" from an open stream. A suspended page can leave it half-open, so notifications are skipped and updates are written into a dead socket. The fix is a heartbeat from the phone and an acknowledgement for each update.
- **Tailscale admin needs two clicks before anything works** (HTTPS certificates, then Serve), and a few more make it safer: an access rule for port 443 only, no Funnel attribute, and key expiry off on the Mac.

## What's already sound

Worth keeping as is:
- Loopback only, Tailscale Serve, Funnel refused ([ADR 0065](adr/0065-phone-page-over-tailscale-serve.md)). A separate token from the ear's, read on each request and compared in constant time.
- The token goes in an `Authorization` header and never in a cookie. A web page elsewhere can't send it, and ion-core sends no CORS headers, so cross-site request forgery doesn't apply. **Keep it that way**: moving to cookies would bring CSRF back.
- A strict CSP (`script-src 'self'`, no inline script), so a cross-site script can't easily read the token from `localStorage`.
- Web Push encrypted to the phone, with an endpoint allowlist against server-side request forgery ([ADR 0066](adr/0066-web-push-without-an-account.md)). Lock-screen text names the task at most.
- Logs without tokens, audio, SDP or IP addresses. An outbox for transcript lines, a 20 s grace period, and session-scoped `session/end`.

## Failure modes

### Security

| # | What can go wrong | Where | Severity |
|---|---|---|---|
| S1 | **Late "yes" counts as fresh.** `/phone/said` calls `heardUser(text)`, which stamps the line with the time it reached the Mac. The outbox keeps lines up to 10 minutes during a drop. A "yes" said before a blip arrives after it as if said now, and `checkSpoken` accepts it for the next 60 s. | `phone.ts` `/phone/said`, `heard.ts`, `link.js` `Outbox` | High |
| S2 | **Cross-ear "yes".** While the phone is active, the Mac ear's transcripts still call `heardUser`. Someone at home (or a TV) saying "yes" near the Mac in wake mode answers the question you were asked on the phone. | `server.ts` `onEarMessage` `transcript` | High |
| S3 | **Decision ids repeat after a restart.** `decisionCounter` lives in memory, so ids start at `d1` again. A task list loaded before a restart, or a late tap, posts `/phone/decisions/d1` and answers whichever question now has that id. | `workers.ts:320`, `phone.ts` decision route | High |
| S4 | **Rotate doesn't stop notifications.** `./ion phone rotate` rewrites the token, but `phone-push.json` keeps every subscription. A lost or sold phone keeps getting task names on its lock screen. Subscriptions are only dropped when the push service says 404/410. | `ion` `phone rotate`, `push.ts` | High (privacy) |
| S5 | **Pairing link in Safari history.** The `#pair=` fragment isn't sent to servers, but it stays in the address bar and in Safari history, which iCloud syncs to your other devices. `readPairing` never clears it. | `app.js` `readPairing` | Medium |
| S6 | **One shared, endless token.** All phones share one token with no expiry and no record of which device used it. You can't sign out one phone, and you can't tell if a second device is using it. | `phone.ts` `authorized`, `ensurePhoneToken` | Medium |
| S7 | **Tailnet identity is optional.** `ION_PHONE_TAILNET_USER` is unset by default, so any device on the tailnet (a shared node, a guest, a tagged server) with the token gets in. | `config.ts`, `ion phone on` | Medium |
| S8 | **No Host or Origin check.** A page on the Mac can't send the token, so this is only defence in depth against DNS rebinding to `127.0.0.1:7812`. | `phone.ts` `handle` | Low |
| S9 | **No rate limits** on `/phone/session` (each mints a paid OpenAI token), `/phone/tool`, or failed logins. A page stuck in a loop costs money; a guessing attacker is not a real risk with a 192-bit token. | `phone.ts` `route` | Low |
| S10 | **Any phone can drop everyone's notifications.** `/phone/push/unsubscribe` removes all subscriptions. | `phone.ts`, `push.ts` `unsubscribeAll` | Low |
| S11 | **Error text goes back to the page.** `handle` returns `err.message` for any exception. | `phone.ts` `handle` | Low |

### Privacy

| # | What | Where |
|---|---|---|
| P1 | **Transcripts may go to iCloud.** The default folder is `~/Documents/Ion/PhoneTranscripts`. With iCloud "Desktop & Documents" on, every phone conversation is uploaded. | `log.ts`, `ION_PHONE_TRANSCRIPTS` |
| P2 | **The Mac's name is public.** Tailscale Serve gets a Let's Encrypt certificate for `machine.tailnet.ts.net`, and every certificate is published in Certificate Transparency logs. A machine called `simons-macbook-pro` tells the world the name. | Tailscale admin |
| P3 | **Lock-screen titles.** Task titles can be private ("reply to the doctor"). `title` is the default; `generic` is safer for a phone that's often on a table. | `ION_PHONE_PUSH_DETAIL` |
| P4 | Audio goes from the phone to OpenAI directly, as on the Mac. Already documented; no change. | |

### Reliability

| # | What can go wrong | Where |
|---|---|---|
| R1 | **Half-open stream.** iOS suspends the page; the TCP connection to Tailscale Serve, and Serve's to ion-core, can stay open. `connected` stays true, so `notifyPhone` skips the push ("phone page open") and `deliver` writes updates into a dead socket and counts them as sent. Nothing comes back to correct it until the socket closes. | `phone.ts` `connected`, `send`; `server.ts` `notifyPhone` |
| R2 | **Requests with no timeout.** `api()` uses `fetch` with no deadline. When the Tailscale path black-holes, a request can hang for minutes. The outbox awaits it with `flushing = true`, so nothing else is sent, and a tool call hangs while the voice model waits in silence. | `app.js` `api`, `link.js` `Outbox.flush` |
| R3 | **Duplicates after a lost reply.** If the Mac handled a POST but the answer was lost, the outbox sends it again: a transcript line twice, an event twice. Tool calls aren't retried by the page, but the voice model, told "Mac unreachable", may call `dispatch_task` again and start the task twice. | `link.js`, `app.js` `response.done` |
| R4 | **Two pages at once.** Safari and the Home Screen app keep separate storage but both can be paired and open. Both get every update, so both speak it; either one's `/phone/state` changes the shared voice state. | `phone.ts` `clients` |
| R5 | **Version mismatch.** An open page keeps its old JavaScript while ion-core restarts with new code. Nothing tells either side, so a changed message shape fails quietly. | no version in the protocol |
| R6 | **Ordering across channels.** Transcript lines go through the outbox; tool calls, decisions and state go directly. After a blip, a tool call can reach the Mac before the words that led to it, so `checkSpoken` waits 2 s and may say "I haven't heard the user answer" to a real yes. | `app.js` `tellMac` vs `api` |
| R7 | **Serve not approved hangs silently.** `tailscale serve --bg ... >/dev/null` waits for an admin approval and prints nothing (seen 4 Dec). | `ion` `phone on` |
| R8 | **Key expiry.** Tailscale node keys expire (180 days by default). When the Mac's expires, the phone shows "Mac unreachable" with no hint why. | Tailscale admin |
| R9 | **Push subscription changes.** The service worker has no `pushsubscriptionchange` handler, so a rotated subscription is only re-sent the next time the page is opened. | `sw.js` |
| R10 | **caffeinate dies quietly.** If it exits, nothing restarts it, and the Mac may sleep. | `phone.ts` `keepAwake` |

## Mitigations

### Quick wins (each well under a day, no protocol change)

1. **Stamp words with when they were said** (S1, R6). The page sends `ageMs` (now minus when the transcript was finished, measured on the phone, so clock skew doesn't matter). ion-core stamps `at = now - ageMs` and doesn't feed lines older than 5 s to `heardUser` at all.

   On the page, when the line is added and in `Outbox.flush` just before posting:

   ```js
   outbox.add("/phone/said", { role, text, sessionId, saidAt: performance.now() });
   body.ageMs = Math.round(performance.now() - body.saidAt);
   ```

   In ion-core:

   ```ts
   const ageMs = clampNumber(body.ageMs, 0, 600_000) ?? 0;
   if (role === "user" && ageMs <= 5_000) heardUser(text, Date.now() - ageMs);
   if (ageMs > 5_000) log("said.late", { ageMs, from: "phone" });
   ```

2. **Answers come only from the active ear** (S2). `heardUser(text, at, source)` and `checkSpoken` accept only words from the ear that's active (`phone?.active ? "phone" : "mac"`). The Mac ear's words while the phone is active are still logged, with `ignored: "phone active"`.
3. **Decisions bound to their task** (S3). Two changes, both small:
   - Make ids unique across restarts: seed `decisionCounter` from the highest id in the session logs, or keep it in `~/.ion` with the task list.
   - The page sends `taskId` with the answer; ion-core answers `409 "that question has changed"` if the decision belongs to another task. The page refreshes and says so.
4. **Rotate drops notifications** (S4). `./ion phone rotate` also empties `subscriptions` in `phone-push.json`. A phone that pairs again subscribes again.
5. **Clear the pairing link** (S5). After reading it, `history.replaceState(null, "", "/")`. `./ion phone pair` says "open it once, then it's gone from the address bar".
6. **Timeouts on every request** (R2). `fetch(path, { signal: AbortSignal.timeout(ms) })`, with 8 s for most paths, 30 s for `/phone/tool`, and none for `/phone/events`. A timeout counts as `retry: true`.
7. **Tell the model when the Mac is gone** (R3). When a tool call fails to reach the Mac, its output says: "The Mac can't be reached, so nothing was done. Tell the user and don't try again until they ask." That stops the model from retrying `dispatch_task` blindly.
8. **Fail loudly when Serve isn't approved** (R7). Run `tailscale serve` with a 15 s limit, keep its output, and when it says Serve isn't enabled, print the approval link it gives and stop.
9. **Require the tailnet login by default** (S7). `./ion phone on` reads the Mac's own login from `tailscale status --json` (`User[Self.UserID].LoginName`) and writes `ION_PHONE_TAILNET_USER` if it's missing. `ION_PHONE_TAILNET_USER=any` opts out.
10. **Host check** (S8). Accept only `Host` equal to the Mac's `.ts.net` name or `127.0.0.1:<port>`; for POSTs with an `Origin`, the same origin only.
11. **Warn about iCloud** (P1). At start, if the transcripts folder is inside iCloud Drive (Desktop & Documents sync on), log `phone.transcripts_icloud` and say so in `./ion phone status`. Suggest `ION_PHONE_TRANSCRIPTS=~/.ion/phone-transcripts`. How to detect it reliably still needs checking (`brctl`, or the folder's real path).
12. **Small ones:** generic error text to the page and details in the log (S11); `unsubscribe` drops only the caller's subscription, sent in the body (S10); restart `caffeinate` when it exits and log it (R10); a `pushsubscriptionchange` handler that posts the new subscription (R9, needs the token in IndexedDB, because a service worker can't read `localStorage`).

### Protocol changes (1–3 days, one pull request)

**A. Liveness from both ends** (R1). The page posts `/phone/alive` every 15 s while visible, and `/phone/away` with `fetch(..., { keepalive: true })` when it goes hidden. ion-core counts a page as connected only if its stream is open **and** it was heard from in the last 35 s.

```ts
get connected() {
  const now = Date.now();
  return [...this.pages.values()].some((p) => p.stream && !p.away && now - p.lastSeen < 35_000);
}
```

That makes notifications work for a pocketed phone, which is the point of them.

**B. Updates wait for an acknowledgement** (R1). Each `announce` goes out with an SSE `id:`. ion-core keeps it "in flight" until the page reports `announce_shown`, `announce_spoken` or `announce_failed`. With no word in 20 s, it calls `attention.notSpoken(id)`, so the update goes back to the front of the queue. On reconnect the page sends `Last-Event-ID`, and ion-core re-sends what's still in flight. The page drops ids it has already shown.

**C. Message ids and deduplication** (R3). Every POST from the page carries `mid` (a random id made once, kept through retries). ion-core keeps the last 500 `mid`s for 15 minutes, and for a repeat returns the first answer without acting again.

- Tool calls use the voice model's `call_id` as their `mid`. Then the page can safely retry a tool call that timed out on the network, up to 3 times with jittered backoff inside the 30 s budget: a `dispatch_task` that already ran returns the same task.
- Decision answers already ignore a second answer (`alreadyAnswered`); with `mid` they also return the same result.

```ts
const seen = new Map<string, { at: number; status: number; body: unknown }>();
async function once(mid: string | undefined, run: () => Promise<[number, unknown]>) {
  const hit = mid && seen.get(mid);
  if (hit) return [hit.status, hit.body] as const;
  const [status, body] = await run();
  if (mid && status < 500) seen.set(mid, { at: Date.now(), status, body });
  return [status, body] as const;
}
```

**D. One speaking page** (R4). Each page instance makes a `pageId` and sends it on every request. Updates go to the page that was used last (last tap, talk or typed message). The others show "Ion is open on another screen" and don't speak. `/phone/state` from a page that isn't active is ignored.

**E. Version handshake** (R5). The first event on the stream is `{ type: "hello", protocol: 2, build: "<git sha>" }`. Every request sends `X-Ion-Protocol`.
- If the page sees a different `build`, it reloads at the next idle moment, never during a call.
- If ion-core gets an older protocol than it supports, it answers `426` and the page reloads at once.
- `phone-push.json` and the device list get a `version` field, and old files are read and upgraded, never rejected.

**F. Rate limits** (S9). A token bucket per route and per device: 6 sessions a minute, 60 tool calls a minute, 30 failed logins a minute (then refuse for a minute, log `phone.unauthorized_burst`, and tell you at the next gap on the Mac: "Someone tried the phone page with a wrong code").

### Authentication and keys (2–4 days, needs a security review)

**G. Pairing code, then a token per device** (S6, S4).
- `./ion phone pair` makes a **one-time pairing code**: 128 bits, valid 10 minutes, used once. It is all the link holds.
- The page trades it at `POST /phone/pair` (with a device name, such as "iPhone") for a **device token**: 256 bits, random.
- The Mac keeps only a SHA-256 hash of each device token, with the name, when it was made and when it was last seen, in `~/.ion/phone-devices.json` (mode 600).
- Tokens expire after 90 days without use; each use moves the date on. An expired phone shows the pairing screen.
- Push subscriptions belong to a device. Revoking it drops them.
- New commands: `./ion phone devices` (name, last seen, notifications on) and `./ion phone revoke <name>`. `rotate` revokes all.
- Upgrade: the old `phone-token` is accepted as a device called "paired before devices" until the next `rotate`, so phones already paired keep working.

**H. Face ID for risky yeses** (optional, after G). Today a stolen token can approve a push or a send. A passkey made at pairing (WebAuthn, platform authenticator, `userVerification: "required"`) works in iOS Home Screen web apps. ion-core sends a challenge with each risky decision, and a Yes tap on such a decision must come back signed. Spoken yeses over the phone stay as they are, because the voice already passes through the spoken-yes check. This makes the token alone not enough for the steps [the safety page](safety.md) cares most about.

**Not recommended now:** signing every request with a key bound to the device (DPoP-style). Traffic already runs inside WireGuard and TLS, and script on the page could use the key anyway. It adds work for little gain over G and H.

**Tailscale node binding** (needs checking first). Serve may pass the phone's tailnet address in `X-Forwarded-For`. If it does, ion-core can ask the local Tailscale API (`tailscale whois`) which device it is and pin each device token to that node. A process on the Mac can forge that header on loopback, so it's only an extra check, never the only one.

### Health checks, logs and recovery

- **`GET /phone/health`** (with the token): ion-core's uptime and build, whether `caffeinate` runs, the stream state per page, the push key, subscriber count and last push result, and the device's token expiry.
- **`./ion phone status`** grows into a doctor:
  - Serve config points at the right port;
  - Funnel off;
  - `ION_PHONE_TAILNET_USER` set;
  - the Mac's and the phone's Tailscale key expiry (warn under 14 days);
  - the certificate's expiry;
  - transcripts folder writable and not in iCloud;
  - the last push result;
  - the paired devices.
- **New log events:** `phone.alive_lost`, `phone.announce.unacked`, `phone.duplicate` (with path), `phone.version_mismatch`, `phone.rate_limited`, `phone.device.paired` / `revoked` / `expired`, `said.late`, `said.ignored_other_ear`. Each carries `pageId` and the device name, never the token. A daily line counts drops, reconnects, unacked updates and duplicates, so the self-review can spot a bad week.
- **On the page:** the status pill names the cause and the fix.

  | What the page sees | What it says |
  |---|---|
  | The phone is offline | "No internet on the phone" |
  | Online, but the Mac doesn't answer for 30 s | "Can't reach the Mac. Is Tailscale on on this phone? Is the Mac awake?" |
  | 401 | "This phone was signed out. Pair again." |
  | 426, or a new build | "Ion was updated. Reloading." |

  A **Check** button runs each step (Mac, events, voice token, microphone permission, notification permission, a test push) and shows which one fails.
- **Permissions.** Read `navigator.permissions.query({ name: "microphone" })` where Safari supports it, and `Notification.permission`. When either is denied, say exactly where to turn it back on (Settings → Ion → Microphone or Notifications for a Home Screen app). Home Screen web apps can ask for the microphone again each time they start; treat a fresh prompt as normal, not as an error.

## Tailscale admin console vs code

**Only in the admin console** (you have to do or approve these):

1. **Turn on MagicDNS and HTTPS certificates** (DNS page). Serve needs both. This is what blocked the 4 Dec test.
2. **Approve Serve for the Mac.** The first `tailscale serve` prints a link to do it; quick win 8 makes `./ion phone on` show it.
3. **An access rule for the Mac's port 443 only**, from your own devices. For example, in the policy file:

   ```json
   {
     "hosts": { "ion-mac": "100.x.y.z" },
     "grants": [{ "src": ["autogroup:member"], "dst": ["ion-mac"], "ip": ["tcp:443"] }]
   }
   ```

   Check this against your other rules first: replacing the default "allow all" rule also cuts off anything else you reach on the Mac (SSH, screen sharing).
4. **No Funnel attribute.** Remove `funnel` from the Mac in `nodeAttrs`, so Funnel can't be switched on even by mistake. `./ion phone` checks for Funnel today; this makes it impossible.
5. **Key expiry off for the Mac** (Machines → the Mac → Disable key expiry). Leave it on for the phone, and let `./ion phone status` warn before it runs out.
6. **Rename the Mac** to something neutral (`ion-home`), because its name ends up in public certificate logs (P2). Pair again after renaming, because the address changes.
7. **Optional:** device approval, so a new device can't join your tailnet without you; Tailnet Lock, so Tailscale's own servers can't add a device to it.

If you lose the phone: remove it in the admin console (that cuts the network path at once), then `./ion phone rotate` (or `revoke` once G exists).

**In code (this repo):** everything else above. Quick win 9 also reads the login from Tailscale, so `ION_PHONE_TAILNET_USER` needs no typing.

## Plan

| Order | What | Findings | Size |
|---|---|---|---|
| 1 | Admin console steps 1–2 and quick win 8, then the open iPhone checks from [phone.md](phone.md#tested) (fixes from 4 Dec, a real notification, Wi-Fi to mobile data) | R7 | an hour |
| 2 | Quick wins 1–3: words stamped by when they were said, answers from the active ear only, decisions bound to tasks | S1, S2, S3, R6 | a day |
| 3 | Quick wins 4–7 and 9–12 | S4, S5, S7, S8, S10, S11, R2, R3, R9, R10, P1 | a day |
| 4 | Admin console steps 3–6 | S7, P2, R8 | an hour, yours |
| 5 | Protocol A–F, one PR, with protocol version 2 | R1, R3, R4, R5, S9 | 2–3 days |
| 6 | Health, doctor, page status and Check button | recovery | a day |
| 7 | Devices G, then Face ID H | S6, S4 | 2–4 days |

Each step gets an ADR where it makes a decision (S1/S2 as one record on "whose words count", G as the pairing record replacing part of ADR 0065).

## Test matrix

"Unit" runs in `npm test` with fakes, as `phone-link.test.ts` and `phone-turns.test.ts` do today. "Scripted" is a second ion-core with a temporary home and ports and a scripted phone, as on 3 Dec. "iPhone" needs the real phone, ideally with Network Link Conditioner (Settings → Developer) for bad networks.

| Area | Case | Expect | How |
|---|---|---|---|
| Happy path | Pair, talk, start a task, hear it finish | Spoken update; one transcript; no push while open | iPhone |
| | Page closed, task needs a yes | Push names the task only; tap opens Ion; Yes works | iPhone |
| | Typed message, no microphone | Ion answers by voice and text | iPhone |
| Degraded network | 3G profile, then "Very Bad Network" | Calls connect in under 10 s or say why; no duplicate transcript lines | iPhone |
| | 100% loss for 30 s mid-call | Voice may keep going; tool calls time out with "Mac can't be reached"; transcript catches up in order | iPhone + unit (Outbox with a hanging `post`) |
| | Hanging request (server never answers) | Outbox continues after the timeout | unit |
| Reconnect | Wi-Fi → mobile data mid-call | Events reconnect; held updates arrive once | iPhone |
| | Phone pocketed for 2 minutes with the page open | Mac stops counting it after 35 s; a finished task sends a push | iPhone + unit (liveness) |
| | Stream killed between send and ack | Update re-sent after 20 s or on `Last-Event-ID`; shown once | unit + scripted |
| | ion-core restarted mid-call | Page sees a new build, reloads when idle; transcript continues | scripted |
| | Mac asleep / Tailscale off on the phone | Pill names the likely cause | iPhone |
| Replay and ordering | Same POST twice with one `mid` | Acted on once, same answer twice | unit |
| | Tool call retried after a lost reply | One task, not two | unit |
| | "yes" queued 3 minutes, then flushed | Logged `said.late`, not counted as an answer | unit |
| | Mac ear hears "yes" while the phone is active | Not counted; logged | unit |
| | Stale Yes tap after a restart (`d1` reused) | 409; nothing approved | unit |
| Permissions denied | Microphone denied | Clear message with the Settings path; typing works | iPhone |
| | Notifications denied, then allowed in Settings | Button says how; next open subscribes | iPhone |
| | Microphone revoked mid-session | Call ends with a message, not silence | iPhone |
| Device swap | New phone paired, old one not revoked | Both listed in `devices`; revoke old: its pushes stop | scripted |
| | `rotate` | All phones signed out and no more pushes to any | unit + scripted |
| | Safari and the Home Screen app both open | Only the last used speaks updates | scripted |
| | Lost phone runbook | After admin removal + revoke: no access, no pushes | iPhone |
| Version mismatch | Old page, new core | 426 or new build → reload, never mid-call | unit + scripted |
| | New page, old core (rollback) | Page works without the new fields | scripted |
| | Old `phone-token` and `phone-push.json` | Read and upgraded; paired phone keeps working | unit |
| Security | No token / wrong token / wrong tailnet login / wrong Host | 401 / 401 / 401 / 421 | unit (some exist) |
| | 40 bad tokens in a minute | Refused for a minute; logged; told on the Mac | unit |
| | Subscription to a non-push host | Refused (exists) | unit |
| | Funnel turned on | `./ion phone on` refuses (exists); with the admin rule, can't be turned on | scripted |

## Security reviews

- **Before step 2 ships:** run `/security-review` on the "whose words count" change, because it changes what counts as your yes. Check it against [the safety page](safety.md).
- **Before step 7:** a short threat model of pairing and devices: a leaked link, a stolen unlocked phone, a malicious app on the Mac, another device on the tailnet, a malicious page in the phone's Safari. Then `/security-review` on the PR. WebAuthn (H) gets its own review of the challenge and replay handling.
- **Tailscale policy review** with the admin steps: that the grant doesn't open more than port 443, and doesn't cut off something you use.
- **Privacy check** of what leaves the Mac: notification text, transcripts and iCloud, certificate logs, OpenAI audio. Update [phone.md](phone.md) with the results.
- Keep the push endpoint allowlist under test: dropping it turns subscribe into a request-forgery tool (ADR 0066).

## Assumptions to check

- That Tailscale Serve removes `Tailscale-User-*` headers sent by the client and sets its own. Tailscale documents this; ion-core relies on it already.
- That Serve passes the client's tailnet address in `X-Forwarded-For` (only needed for node binding).
- How long iOS keeps a suspended page's connection open. R1 assumes it can stay half-open; the liveness change is right either way.
- That Safari history, and so iCloud, keeps the `#pair=` fragment (S5). Clearing it is cheap either way.
- WebAuthn with Face ID in a Home Screen web app on the iOS version you run (H).
