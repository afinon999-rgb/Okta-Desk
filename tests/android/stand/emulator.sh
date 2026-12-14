#!/bin/bash
# Disposable Google APIs emulator, never a physical device. No service credentials.
set -euo pipefail
umask 077
export PATH="$ANDROID_HOME/platform-tools:$PATH"
sdk="$ANDROID_HOME/cmdline-tools/latest/bin"
export ANDROID_USER_HOME="$RUNNER_TEMP/stand-android"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
mkdir -p "$ANDROID_AVD_HOME"
cd "$RUNNER_TEMP"
image='system-images;android-33;google_apis;x86_64'
sudo setfacl -m "u:$(id -un):rw" /dev/kvm
packages=("$image")
[[ -x "$ANDROID_HOME/emulator/emulator" ]] || packages+=(emulator)
[[ -x "$ANDROID_HOME/platform-tools/adb" ]] || packages+=(platform-tools)
for attempt in 1 2 3; do
  if "$sdk/sdkmanager" "${packages[@]}" > "$RUNNER_TEMP/sdk.log"; then break; fi
  if [ "$attempt" = 3 ]; then exit 1; fi
  sleep 5
done
echo no | "$sdk/avdmanager" create avd --name stand --path "$ANDROID_AVD_HOME/stand.avd" --package "$image"
test -s "$ANDROID_AVD_HOME/stand.avd/config.ini"
if [[ ! -s "$ANDROID_AVD_HOME/stand.ini" ]]; then
  printf '%s\n' 'avd.ini.encoding=UTF-8' "path=$ANDROID_AVD_HOME/stand.avd" 'target=android-33' > "$ANDROID_AVD_HOME/stand.ini"
fi
adb start-server
"$ANDROID_HOME/emulator/emulator" -avd stand -no-window -no-snapshot -no-audio -no-boot-anim -memory 3072 -gpu swiftshader_indirect -writable-system -port 5554 > "$RUNNER_TEMP/emulator.log" 2>&1 &
boot() {
  timeout 90 adb wait-for-device
  for x in {1..120}; do
    if [[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ]]; then break; fi
    sleep 2
  done
  [[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ]]
  [[ "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1 || "$(adb shell getprop ro.boot.qemu | tr -d '\r')" = 1 ]]
  [[ "$(adb shell getprop ro.build.type | tr -d '\r')" = userdebug ]]
  adb shell input keyevent 82
}
boot
adb shell pm path com.google.android.gms
adb shell pm path com.android.vending || echo 'AVD has no Play Store'
# This CA exists only for this AVD, binding a single loopback HTTPS site.
openssl req -x509 -nodes -newkey rsa:2048 -days 1 -subj '/CN=Desk ephemeral AVD test CA' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout ca.key -out ca.pem 2>/dev/null
openssl req -nodes -new -newkey rsa:2048 -keyout site.key -out site.csr -subj '/CN=desk.oktabrew.ru' 2>/dev/null
printf '%s\n' 'subjectAltName=DNS:desk.oktabrew.ru' 'basicConstraints=critical,CA:FALSE' 'extendedKeyUsage=serverAuth' > ext
openssl x509 -req -in site.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out site.pem -days 1 -extfile ext
rm ca.key
openssl verify -CAfile ca.pem -verify_hostname desk.oktabrew.ru site.pem
hash=$(openssl x509 -subject_hash_old -in ca.pem -noout)
adb root
adb wait-for-device
adb remount -R > remount.log 2>&1 || grep -qi "^rebooting device" remount.log || { cat remount.log; exit 1; }
cat remount.log
if grep -qi 'reboot' remount.log; then
  sleep 15
  boot
  adb root
  adb wait-for-device
  adb remount
fi
adb shell "test ! -e /system/etc/security/cacerts/$hash.0"
adb push ca.pem "/system/etc/security/cacerts/$hash.0"
adb shell "chmod 0644 /system/etc/security/cacerts/$hash.0 && restorecon /system/etc/security/cacerts/$hash.0"
adb shell "printf '\\n127.0.0.1 desk.oktabrew.ru\\n' >> /system/etc/hosts"
adb shell grep desk.oktabrew.ru /system/etc/hosts
adb reverse tcp:443 tcp:14443
adb reverse --list | grep 'tcp:443 tcp:14443'
adb shell settings put system screen_off_timeout 1800000
adb shell svc power stayon true
# Exercise the built-in WebView and exclude the Chrome first-run wizard.
adb shell pm disable-user --user 0 com.android.chrome
adb shell input keyevent 3
cd "$GITHUB_WORKSPACE"
echo '98de7ccedc1842c9bfaa43a133d7b90c401afc943936c024d0c523a2f707a925  android/artifacts/Okta-Desk-2.0.2.apk' | sha256sum -c
adb install android/artifacts/Okta-Desk-2.0.0.apk
adb install -r -g android/artifacts/Okta-Desk-2.0.2.apk
adb shell dumpsys package ru.oktabrew.desk.mobile | grep 'versionCode=14 ' > "$RUNNER_TEMP/version"
echo 'OKTA_ANDROID_FIXTURE_INSTALLED'
