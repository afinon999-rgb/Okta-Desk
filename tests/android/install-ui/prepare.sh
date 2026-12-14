#!/usr/bin/env bash
set -euo pipefail
umask 077
openssl req -x509 -nodes -newkey rsa:2048 -days 1 -subj '/CN=Desk ephemeral local QA' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout ca.key -out ca.pem 2>/dev/null
openssl req -nodes -new -newkey rsa:2048 -keyout site.key -out site.csr -subj '/CN=localhost' 2>/dev/null
printf '%s\n' 'subjectAltName=DNS:localhost' 'basicConstraints=critical,CA:FALSE' 'extendedKeyUsage=serverAuth' > ext
openssl x509 -req -in site.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out site.pem -days 1 -extfile ext
rm ca.key
openssl verify -CAfile ca.pem -verify_hostname localhost site.pem
for alias in demo other;do
  openssl rand -hex 24 > "$alias.pass"
  keytool -genkeypair -alias "$alias" -keyalg RSA -keysize 3072 -validity 2 -storetype PKCS12 -keystore "$alias.p12" -storepass:file "$alias.pass" -dname 'CN=Temporary QA Only' -noprompt 2>/dev/null
done
for code in 14 15 16; do
  opts=()
  # Only the two WebView clients trust the loopback site. The incoming package
  # must be non-testOnly to be presented by the ordinary Android installer.
  if [[ "$code" != 16 ]]; then opts=(--test-ca "$PWD/ca.pem"); fi
  python3 "$GITHUB_WORKSPACE/candidate/android/mobile/build.py" --version-name "2.0.$((code - 12))" --version-code "$code" "${opts[@]}" "$PWD/client.apk" >build.log 2>&1 || { tail -25 build.log; exit 1; }
  apksigner sign --ks demo.p12 --ks-pass file:demo.pass --out "$code.apk" client.apk
  apksigner verify "$code.apk"
  echo "READY temporary test build $code"
done
apksigner sign --ks other.p12 --ks-pass file:other.pass --out different.apk client.apk
rm -f -- demo.pass other.pass demo.p12 other.p12 client.apk
