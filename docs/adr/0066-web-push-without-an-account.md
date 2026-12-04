# Notifications use standard Web Push from the Mac, with no account or push app

Status: Accepted, 2026-12-03 (prototype).

## Context
iOS suspends a web page soon after the screen locks, so a finished task or a waiting question can't reach a pocketed phone over the page's connection. The options were APNs for a native app (paid developer program, an APNs key), a push app with its own account (ntfy, Pushover: a third party sees the messages), or Web Push. iOS supports Web Push for Home Screen web apps since 16.4.

## Decision
- Web Push (RFC 8030/8291/8292), written with `node:crypto` and no new dependency. The Mac makes its own VAPID key pair once and keeps it with the subscriptions in `~/.ion/phone-push.json` (mode 600). Payloads are encrypted to the phone's key, so Apple's push service carries them but can't read them.
- Push is sent only when no phone page is connected and no AirPods are on the Mac, for: task finished, failed or cancelled (`workers.onFinished`), and a new decision (`workers.onDecisionOpened`).
- The text names the task at most (`ION_PHONE_PUSH_DETAIL=generic` drops that). It never carries a result or the command being asked about, because it shows on the lock screen.
- Subscriptions are accepted only for known push services over HTTPS on the default port (`allowedEndpoint`). Otherwise the pairing token would let anyone make the Mac POST to any host. At most 6 pushes a minute and 5 subscriptions. 404 and 410 drop a subscription.

## Consequences
- No new account. Apple needs a VAPID `sub` claim: the default `mailto:ion@example.com` is a placeholder, and `ION_PHONE_PUSH_CONTACT` can change it if Apple rejects it.
- Dropping the endpoint allowlist turns the subscribe call into a server-side request forgery tool.
- Putting results in the notification shows them on a locked phone.

## Where
- `ion-core/src/push.ts`: `PhonePush`, `encryptPayload`, `vapidHeader`, `allowedEndpoint`
- `ion-core/src/phone.ts`: `pushForTaskFinished`, `pushForDecision`
- `ion-core/src/server.ts`: `notifyPhone`
