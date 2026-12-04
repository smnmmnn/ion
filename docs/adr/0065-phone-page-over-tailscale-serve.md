# The phone page is served on its own loopback port, reached only through Tailscale Serve

Status: Accepted, 2026-12-03 (prototype).

## Context
Anyone who reaches ion-core can start Claude Code tasks on the Mac, so ion-core binds `127.0.0.1` only. The phone needs a way in from outside the Mac. It also needs HTTPS, because iOS only grants the microphone, service workers and Web Push to secure pages. A native app would need the paid Apple developer program and a new ear. The Mac ear also owns ion-core's single `/ear` connection and takes it back within 2 seconds.

## Decision
- With `ION_PHONE=1`, ion-core opens a second listener, also on `127.0.0.1`. It serves the phone page and a narrow `/phone/*` API, and nothing of ion-core's own API.
- `./ion phone on` puts it on the tailnet with `tailscale serve` (HTTPS with a tailnet certificate, tailnet only). It refuses to run while Tailscale Funnel is on. Nothing binds `0.0.0.0` or a Tailscale address directly.
- The phone has its own token (`~/.ion/phone-token`), read on every request, so `./ion phone rotate` signs phones out without a restart. It's handed over in a URL fragment, never sent to a server. `ION_PHONE_TAILNET_USER` can also require Tailscale's identity header.
- The page is a web app. It runs the same Realtime session as the Mac ear over WebRTC, with an OpenAI token minted per session, and relays tool calls over HTTP.
- The phone isn't a second `/ear`. While its event stream is open, `deliver` in `server.ts` routes Ion's updates and control messages to it. Meanwhile, the Mac ear's voice state, headset changes and session endings are ignored, so the two don't fight.
- `give_controls` and `open_on_mac` are hidden from the phone session and refused by the bridge.

## Consequences
- Removing the loopback bind, or serving with Funnel, puts a remote control for the Mac on the internet behind one token.
- Reusing the ear's token for the phone would mean a leaked pairing link also exposes the full API, and rotating it would break the Mac ear.
- Only one ear is "active" at a time, and the phone wins while connected. Real handoff (which device has the AirPods) is still to do.

## Where
- `ion-core/src/phone.ts`: `PhoneLink` (`handle`, `route`, `openEvents`, `authorized`), `phoneSessionUpdate`, `PHONE_HIDDEN_TOOLS`
- `ion-core/src/server.ts`: `deliver`, `macHeadset`, the phone guards in `onEarMessage` and the ear's close handler
- `ion`: `phone`, `phone_checks`
