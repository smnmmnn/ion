# Ion

Talk to the AI agents working on your Mac without looking at the screen. Put your AirPods in, say "hey Ion", and ask it to do things: look something up, fix a bug, answer an email. Ion runs the work as Claude Code tasks and asks you out loud before anything risky. Nod to say yes.

Ion has two parts:
- **ion-ear**, a Swift menu-bar app that listens and speaks.
- **ion-core**, a local TypeScript server that runs Ion's tools and tasks.

## Start

```bash
cp ion-core/.env.example ion-core/.env    # then set OPENAI_API_KEY in it
./ion                                     # build and start both parts; run it again after any change
```

Then say "hey Ion, what can you do?" Full steps are in [Setup](docs/setup.md).

## Docs

- [Principles](docs/PRINCIPLES.md)
- [Setup](docs/setup.md)
- [How Ion works](docs/how-it-works.md)
- [Voice tools](docs/voice-tools.md)
- [Safety](docs/safety.md)
- [The ear](docs/ear.md)
- [Dictation](docs/dictation.md)
- [Configuration](docs/configuration.md)
- [The improvement loop](docs/feedback-loop.md)
- [Self-review](docs/self-review.md)
- [Evals](docs/evals.md)
- [Development](docs/development.md)
- [Status](docs/status.md)
- [Skills and the registry](docs/skills.md)
- [Open-sourcing Ion](docs/open-source.md)
- [Proposal: calls](docs/calls-integration.md)

The full list, with what's on each page, is in [docs/README.md](docs/README.md).

## License

Apache 2.0. See [LICENSE](LICENSE).

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).
