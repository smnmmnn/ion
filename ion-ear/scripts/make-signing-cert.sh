#!/bin/bash
# Creates a self-signed code-signing certificate, "Ion Local Signing", in your login keychain.
# bundle.sh signs Ion with it, so every build has the same identity and macOS keeps its
# permissions (Device Control / Accessibility for pasting dictations, microphone, speech)
# across rebuilds. Run once per Mac. The certificate is only used to sign Ion locally.
set -euo pipefail
NAME="Ion Local Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if security find-certificate -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; then
  echo "\"$NAME\" is already in your login keychain."
  exit 0
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
basicConstraints = critical, CA:false
EOF
# macOS's own openssl (LibreSSL) writes a .p12 the keychain can import.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$TMP/cert.cnf" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
PASS=$(/usr/bin/openssl rand -hex 16)
/usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" \
  -out "$TMP/ion.p12" -passout "pass:$PASS"
# -T lets codesign use the key without asking each time.
security import "$TMP/ion.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null
echo "Added \"$NAME\" to your login keychain. Rebuild with scripts/bundle.sh, then allow Ion once more."
