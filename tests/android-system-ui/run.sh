#!/usr/bin/env bash
# Disposable public hosted runner only; never builds or signs the application.
set -euo pipefail
[[ ${GITHUB_REPOSITORY_ID:?} == 1480515662 ]]
[[ ${GITHUB_REF:?} == refs/heads/codex/mobile19-system-ui-check ]]
[[ ${GITHUB_EVENT_NAME:?} == push ]]
source_root=$(realpath -- "${1:?exact source checkout}")
test_root=$(cd -- "$(dirname -- "$0")" && pwd)
export JAVA_HOME="$JAVA_HOME_21_X64" PATH="$JAVA_HOME_21_X64/bin:$PATH"
export ANDROID_BUILD_TOOLS_DIR="$ANDROID_HOME/build-tools/35.0.0"
export ANDROID_PLATFORM="$ANDROID_HOME/platforms/android-35"
export ANDROID_AVD_HOME="$RUNNER_TEMP/dialog-ui-avds"
work=$(mktemp -d "$RUNNER_TEMP/dialog-ui.XXXXXXXX")
emulator_pid=''
trap 'if [[ -n "$emulator_pid" ]]; then kill "$emulator_pid" 2>/dev/null || true; fi; rm -rf -- "$work" "$ANDROID_AVD_HOME"' EXIT
# Only the disposable hosted runner provisions its API 35 SDK/image.
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" 'platforms;android-35' 'build-tools;35.0.0' 'emulator' 'platform-tools' 'system-images;android-35;google_apis;x86_64'
python3 "$test_root/prepare.py" "$source_root" "$work"
export PROBE_STORE_PASSWORD
PROBE_STORE_PASSWORD=$(openssl rand -hex 24)
keytool -genkeypair -keystore "$work/disposable.p12" -storetype PKCS12 -storepass:env PROBE_STORE_PASSWORD -keypass:env PROBE_STORE_PASSWORD -alias disposable -keyalg RSA -keysize 2048 -validity 2 -dname 'CN=Disposable Offline UI Probe' -noprompt
"$ANDROID_BUILD_TOOLS_DIR/apksigner" sign --ks "$work/disposable.p12" --ks-pass env:PROBE_STORE_PASSWORD --ks-key-alias disposable --out "$work/probe-signed.apk" "$work/probe-aligned.apk"
"$ANDROID_BUILD_TOOLS_DIR/apksigner" verify "$work/probe-signed.apk"
unset PROBE_STORE_PASSWORD
mkdir -p "$ANDROID_AVD_HOME"
test -c /dev/kvm
sudo setfacl -m "u:$(id -un):rw" /dev/kvm
printf 'no\n' | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd --name DisposableDialogUi --package 'system-images;android-35;google_apis;x86_64' --device pixel_6
"$ANDROID_HOME/emulator/emulator" -avd DisposableDialogUi -port 5554 -no-window -no-snapshot -wipe-data -no-boot-anim -no-audio -gpu swiftshader_indirect >"$work/emulator.log" 2>&1 &
emulator_pid=$!
adb="$ANDROID_HOME/platform-tools/adb"
timeout 300 "$adb" -s emulator-5554 wait-for-device
for attempt in {1..120}; do
  if [[ $("$adb" -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r') == 1 ]]; then break; fi
  sleep 2
done
[[ $("$adb" -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r') == 1 ]]
python3 "$test_root/device.py" "$work" "$GITHUB_WORKSPACE/system-ui-images"
