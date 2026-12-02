# Security policy

Ion runs on your own Mac and can act for you: it starts Claude Code workers, runs commands and reaches your connected services. Security problems matter, so please report them privately.

## Reporting a vulnerability

Use GitHub's private reporting: the **Security** tab of this repository, then **Report a vulnerability**. Please don't open a public issue, pull request or discussion for a security problem.

Include what you found, how to reproduce it, and what an attacker could do with it. Leave out real API keys, tokens, transcripts and personal data. If you need to show a log, mask it first (see [Open-sourcing Ion](docs/open-source.md#personal-data-in-logs)).

You'll get an answer within a week. Fixes go to `main`. There are no versioned releases yet, so only the latest `main` is supported.

## What counts

Things worth reporting include:

- A way for a worker to do a risky step (push, send, delete, write outside the project) without the spoken yes that [the permission policy](docs/safety.md) requires, or a yes being taken from something you didn't say.
- A way for another local process or a web page to drive ion-core without the token in `~/.ion/token`, or for ion-core to listen beyond `127.0.0.1`.
- Secrets or personal data leaking into the repo, logs that should be masked, or anything sent off your Mac that the docs don't describe.
- A prompt injection, for example in a web page, email or document a task reads, that gets a worker past those checks.

Bugs in Claude Code, connectors or the voice providers themselves belong with those projects. Tell us anyway if Ion makes one of them worse.

## Keeping your own setup safe

- API keys live in `ion-core/.env`, which git ignores. Never commit it.
- `~/.ion` holds your conversations, tasks and token, and stays outside the repo.
- Before pasting a log or transcript into an issue, read it: names, message text and phone numbers aren't masked.
