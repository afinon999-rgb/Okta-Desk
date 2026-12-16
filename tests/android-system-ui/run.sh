#!/usr/bin/env bash
# Disposable hosted runner only. Nothing here is an application release.
set -euo pipefail
[[ ${GITHUB_REPOSITORY_ID:?} == 1480515662 ]]
[[ ${GITHUB_REF:?} == refs/heads/codex/mobile17-system-ui-check ]]
[[ ${GITHUB_EVENT_NAME:?} == push ]]
source_root=$(realpath -- "${1:?exact source checkout}")
test_root=$(cd -- "$(dirname -- "$0")" && pwd)
export JAVA_HOME="$JAVA_HOME_21_X64" PATH="$JAVA_HOME_21_X64/bin:$PATH"
export ANDROID_BUILD_TOOLS_DIR="$ANDROID_HOME/build-tools/35.0.0"
export ANDROID_PLATFORM="$ANDROID_HOME/platforms/android-35"
export DESK_ANDROID_MAVEN_CACHE="$GITHUB_WORKSPACE/.sites-runtime/android-maven"
export ANDROID_AVD_HOME="$RUNNER_TEMP/system-ui-avds"
work=$(mktemp -d "$RUNNER_TEMP/system-ui.XXXXXXXX")
emulator_pid=''
trap 'if [[ -n "$emulator_pid" ]]; then kill "$emulator_pid" 2>/dev/null || true; fi; rm -rf -- "$work" "$ANDROID_AVD_HOME"' EXIT
# Restore-only cache: neither this workflow nor the builder may populate it.
chmod -R a-w "$DESK_ANDROID_MAVEN_CACHE"
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" 'platforms;android-35' 'build-tools;35.0.0' 'emulator' 'platform-tools' 'system-images;android-35;google_apis;x86_64'
python3 "$test_root/prepare.py" "$source_root" "$work"
# Random disposable test certificate. No production certificate or signing service.
export PROBE_STORE_PASSWORD
PROBE_STORE_PASSWORD=$(openssl rand -hex 24)
keytool -genkeypair -keystore "$work/disposable.p12" -storetype PKCS12 -storepass:env PROBE_STORE_PASSWORD -keypass:env PROBE_STORE_PASSWORD -alias disposable -keyalg RSA -keysize 2048 -validity 2 -dname 'CN=Disposable Emulator Only' -noprompt
for code in 16 17 probe; do
  input="$work/$code-unsigned.apk"
  if [[ $code == 17 ]]; then input="$work/17-raw.apk"; fi
  if [[ $code == probe ]]; then input="$work/probe-aligned.apk"; fi
  "$ANDROID_BUILD_TOOLS_DIR/apksigner" sign --ks "$work/disposable.p12" --ks-pass env:PROBE_STORE_PASSWORD --ks-key-alias disposable --out "$work/$code-signed.apk" "$input"
  "$ANDROID_BUILD_TOOLS_DIR/apksigner" verify "$work/$code-signed.apk"
done
unset PROBE_STORE_PASSWORD
mkdir -p "$ANDROID_AVD_HOME"
test -c /dev/kvm
sudo setfacl -m "u:$(id -un):rw" /dev/kvm
printf 'no\n' | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd --name DisposableSystemUi --package 'system-images;android-35;google_apis;x86_64' --device pixel_6
"$ANDROID_HOME/emulator/emulator" -avd DisposableSystemUi -port 5554 -no-window -no-snapshot -wipe-data -no-boot-anim -no-audio -gpu swiftshader_indirect >"$work/emulator.log" 2>&1 &
emulator_pid=$!
adb="$ANDROID_HOME/platform-tools/adb"
timeout 300 "$adb" -s emulator-5554 wait-for-device
for attempt in {1..120}; do
  if [[ $("$adb" -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r') == 1 ]]; then break; fi
  sleep 2
done
[[ $("$adb" -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r') == 1 ]]
python3 "$test_root/device.py" "$work" "$GITHUB_WORKSPACE/system-ui-images"
