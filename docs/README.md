# Ion docs

One page per topic. When something user-facing changes, update the page it belongs to. For something new, add a page here and link it from this list and the main README.

- [Manifesto](MANIFESTO.md): the shape of work, and the ideas behind Ion.
- [Design principles](design-principles.md): what a voice-first agent has to get right, and what went wrong each time Ion didn't.

**Using Ion**
- [Setup](setup.md): install and start both parts.
- [How Ion works](how-it-works.md): the two parts, the voice, when Ion speaks up.
- [Voice tools](voice-tools.md): everything Ion can do when you talk to it.
- [Safety](safety.md): autonomy, what workers may do without asking, connectors.
- [Computer use](computer-use.md): seeing and driving Mac apps: on-screen only, look-only by default, an app allowlist, full control off and every click or keystroke asked.
- [Skills and the registry](skills.md): what skills are, the registry manifest, and how Ion recommends one.
- [The ear](ear.md): wake phrase, stem press, talk shortcut, notch, ear settings.
- [Ion on your phone](phone.md): a prototype: talk to Ion from the iPhone over your private Tailscale network, with notifications (off by default).
- [Configuration](configuration.md): every ion-core setting, and the files in `~/.ion`.

**Improving Ion**
- [The improvement loop](feedback-loop.md): tell Ion what to do better and it builds the change.
- [Self-review](self-review.md): the numbers Ion keeps after each conversation, and the review you run to find what went wrong.
- [Evals](evals.md): replay past conversations against new instructions.

**Working on Ion**
- [Development](development.md): checks, auto-restart, logs, keeping the docs current, the no-comments rule.
- [Decision records](adr/README.md): an archive of why the code is the way it is, up to 4 Dec 2026. New decisions go in commit messages and tests.
- [Status](status.md): what's tested, known limits, what's next.
- [Open-sourcing Ion](open-source.md): the license, personal data in logs and commit history, and the checklist before going public.
- [Proposal: talking with the iPhone locked](design/locked-talk.md): what iOS allows, the security rules, and a plan for a native app that keeps talking after the phone locks (not built).
- [Proposal: recall](design/recall.md): remember everything by searching the raw record of conversations and tasks, with no memory files (not built).
- [Proposal: calls](calls-integration.md): how Ion could help with Meet, Zoom, phone and FaceTime calls (not built).
- [Parked: listening in on a meeting](listen-in.md): following a meeting as it happens, why it was taken out, and what would bring it back (not built).
- [Proposal: Ion on the iPhone](iphone-handoff.md): which features carry over from the Mac to an iPhone ear, which are hard, and which are impossible (not built).
- [Proposal: hardening the phone handoff](phone-hardening.md): what can still go wrong with the phone (security, privacy, reliability), the fixes in order, Tailscale admin steps and a test matrix (not built).
