# Setup

You need a Mac, AirPods (or the Mac's own mic and speakers), an OpenAI API key, and Claude Code signed in.

## 1. Check Claude Code

Ion's workers use your normal Claude Code setup: its login, settings, MCP servers and CLAUDE.md files. Check it works on its own first:

```bash
claude -p "say ok"
```

## 2. Start ion-core

```bash
cd ion-core
cp .env.example .env        # then set OPENAI_API_KEY in .env
npm install
npm start                   # listens on 127.0.0.1:7811 and writes ~/.ion/token
```

Or use `npm run dev` instead of `npm start`. It restarts ion-core by itself after code changes, but never mid-task or mid-sentence. See [Development](development.md#auto-restart).

## 3. Start ion-ear

In a second terminal:

```bash
cd ion-ear
./scripts/bundle.sh         # builds build/Ion.app
open build/Ion.app          # a waveform icon appears in the menu bar
```

On first launch, macOS asks for microphone and speech recognition access. It asks for motion access the first time Ion waits for a nod, and for Accessibility the first time you dictate.

macOS ties these permissions to the app's signature. Run `ion-ear/scripts/make-signing-cert.sh` once before the first build: it adds a self-signed "Ion Local Signing" certificate to your login keychain, and `bundle.sh` signs with it, so the permissions survive rebuilds. Without it the app is signed ad hoc, and macOS forgets the permissions, Accessibility included, after each rebuild. `ION_SIGN_IDENTITY` picks another signing identity.

## 4. Talk

Put your AirPods in and say "hey Ion, what can you do?" Without AirPods, press ⌥Space.

Settings are in [Configuration](configuration.md).
