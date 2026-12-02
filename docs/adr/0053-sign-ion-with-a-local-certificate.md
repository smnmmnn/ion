# Sign Ion with a local self-signed certificate

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
macOS ties permissions (microphone, speech recognition, motion, Accessibility) to the app's signature. An ad hoc signature changes on every build, so macOS forgets the permissions after each rebuild. A paid Apple certificate is more than a local dev tool needs.

## Decision
`make-signing-cert.sh` makes a self-signed code-signing certificate, "Ion Local Signing", once per Mac, and puts it in the login keychain. `bundle.sh` signs with it, so every build has the same identity.
- It uses macOS's own `/usr/bin/openssl` (LibreSSL), because that writes a .p12 file the keychain can import. Another openssl on PATH (for example from Homebrew) may write one it can't.
- It imports the key with `-T /usr/bin/codesign`, so codesign can use the key without macOS asking for the keychain password on every build.
- The certificate is only for signing Ion on this Mac.

## Consequences
Replacing `/usr/bin/openssl` with plain `openssl` can make the import fail on some machines. Dropping `-T` makes every build stop at a keychain prompt.

## Where
- `ion-ear/scripts/make-signing-cert.sh`
- `ion-ear/scripts/bundle.sh`: picks the signing identity
