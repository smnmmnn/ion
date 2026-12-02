# Ion

Ion is a voice-first work partner. It owns the mechanics of digital work so you can think, move and work away from your desk. Put your AirPods in, say "hey Ion", and talk. You own the thinking; Ion owns the screen.

## What Ion does

- **Voice first.** You talk, Ion talks back, briefly. You never need to look at or click anything. Nod or shake your head to answer yes or no.
- **End to end.** Give it a goal and it carries it through: research, draft, format, organize, send. It decides small things itself and asks only about choices that matter.
- **Quick answers.** Questions about your email, calendar, notes, documents or the web get answered in the same turn by a read-only lookup.
- **Your services.** Ion reaches Gmail, Slack, Notion and the like only through your Claude connectors. It has no tokens or integrations of its own.
- **Your Mac.** Tasks can use your Mac apps (Notes, Calendar, Mail and others) and your own Chrome, signed in as you.

Ion has two parts:
- **ion-ear**, a Swift menu-bar app that listens and speaks.
- **ion-core**, a local TypeScript server that runs Ion's tools and runs work as Claude Code tasks.

## Autonomy and safety

- Work that changes things runs as a task in Claude Code. Lookups are read-only.
- Risky steps (sending, pushing, publishing, deleting, spending money) need your spoken yes first.
- Autonomy is **balanced** by default. Set it to careful to be asked more often, or autonomous to never be asked. Details in [Safety](docs/safety.md).

## Start

```bash
cp ion-core/.env.example ion-core/.env    # then set OPENAI_API_KEY in it
./ion                                     # build and start both parts; run it again after any change
```

Then say "hey Ion, what can you do?" Full steps are in [Setup](docs/setup.md). To work on Ion itself, see [Development](docs/development.md).

## Docs

- [Principles](docs/PRINCIPLES.md)
- [Setup](docs/setup.md)
- [How Ion works](docs/how-it-works.md)
- [Voice tools](docs/voice-tools.md)
- [Safety](docs/safety.md)
- [The ear](docs/ear.md)
- [Configuration](docs/configuration.md)
- [The improvement loop](docs/feedback-loop.md)
- [Self-review](docs/self-review.md)
- [Evals](docs/evals.md)
- [Development](docs/development.md)
- [Status](docs/status.md)
- [Skills and the registry](docs/skills.md)
- [Open-sourcing Ion](docs/open-source.md)
- [Computer use](docs/computer-use.md)
- [Proposal: calls](docs/calls-integration.md)

The full list, with what's on each page, is in [docs/README.md](docs/README.md).

## License

Apache 2.0. See [LICENSE](LICENSE).

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).
