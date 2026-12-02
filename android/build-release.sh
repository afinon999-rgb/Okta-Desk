#!/usr/bin/env bash
# Supply a PKCS#12 keystore and a mode-0600 file containing its password.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
build_tools=${ANDROID_BUILD_TOOLS_DIR:-${ANDROID_HOME:-}/build-tools/35.0.0}
: "${DESK_KEYSTORE:?Set DESK_KEYSTORE}" "${DESK_PASSWORD_FILE:?Set DESK_PASSWORD_FILE}"
destination=${1:?Pass an output APK path}
project_tmp=$(mktemp -d)
trap 'rm -rf -- "$project_tmp"' EXIT
mkdir -p "$(dirname "$destination")"
bash "$src/build-unsigned.sh" "$project_tmp/aligned.apk"
"$build_tools/apksigner" sign --ks "$DESK_KEYSTORE" --ks-key-alias okta-desk --ks-pass "file:$DESK_PASSWORD_FILE" --v4-signing-enabled false --out "$project_tmp/release.apk" "$project_tmp/aligned.apk"
"$build_tools/apksigner" verify --verbose --print-certs "$project_tmp/release.apk" > "$project_tmp/verification.txt"
node --input-type=module - "$src/release.json" "$project_tmp/verification.txt" <<'VERIFY'
import {readFileSync} from 'node:fs';
const [manifest,report]=process.argv.slice(2);
const pin=JSON.parse(readFileSync(manifest)).signerSha256;
const output=readFileSync(report,'utf8');
const signers=[...output.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/gm)];
if(signers.length!==1||signers[0][1]!==pin)throw new Error('Unexpected Android signing certificate');
if(!/^Verified using v2 scheme .*: true$/m.test(output))throw new Error('APK v2 signature required');
VERIFY
"$build_tools/zipalign" -c -p 4 "$project_tmp/release.apk"
cp "$project_tmp/release.apk" "$destination"
