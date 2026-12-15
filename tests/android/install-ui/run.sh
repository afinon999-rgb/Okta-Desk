#!/usr/bin/env bash
# No accounts, production signing keys or phone. APKs stay on the disposable runner.
set -euo pipefail
umask 077
[[ "$GITHUB_REPOSITORY_ID" == 1480515662 && "$GITHUB_REF" == refs/heads/qa/mobile-install-dialog ]]
[[ "$PLATFORM_API" == 27 || "$PLATFORM_API" == 30 || "$PLATFORM_API" == 33 || "$PLATFORM_API" == 35 || "$PLATFORM_API" == 36 ]]
export ANDROID_USER_HOME="$RUNNER_TEMP/fixture-android"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
export JAVA_HOME="$JAVA_HOME_21_X64"
export ANDROID_BUILD_TOOLS_DIR="$ANDROID_HOME/build-tools/35.0.0" ANDROID_PLATFORM="$ANDROID_HOME/platforms/android-35"
export DESK_ANDROID_MAVEN_CACHE="$GITHUB_WORKSPACE/.sites-runtime/android-maven"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_BUILD_TOOLS_DIR:$PATH"
mkdir -p "$ANDROID_AVD_HOME" "$RUNNER_TEMP/installer-ui" "$DESK_ANDROID_MAVEN_CACHE"
tmp=$(mktemp -d "$RUNNER_TEMP/fixture.XXXXXXXX")
trap 'if [[ -n "${pid:-}" ]];then kill "$pid" 2>/dev/null || true;fi; rm -rf -- "$tmp"' EXIT
cd "$tmp"
# Google's API 27 image is x86 only; 30 and the existing platforms provide x86_64.
image_arch=x86_64
if [[ "$PLATFORM_API" == 27 ]]; then image_arch=x86; fi
image="system-images;android-$PLATFORM_API;google_apis;$image_arch"
sdk="$ANDROID_HOME/cmdline-tools/latest/bin"
test -c /dev/kvm
sudo setfacl -m "u:$(id -un):rw" /dev/kvm
for attempt in 1 2 3;do
  if "$sdk/sdkmanager" "$image" 'platforms;android-35' 'build-tools;35.0.0' emulator platform-tools >sdk.log;then break;fi
  [[ "$attempt" != 3 ]] || exit 1
  sleep 3
done
echo no | "$sdk/avdmanager" create avd --name UpdateCheck --path "$ANDROID_AVD_HOME/check.avd" --package "$image" --device pixel_6
if [[ ! -s "$ANDROID_AVD_HOME/UpdateCheck.ini" ]];then
  printf '%s\n' 'avd.ini.encoding=UTF-8' "path=$ANDROID_AVD_HOME/check.avd" "target=android-$PLATFORM_API" > "$ANDROID_AVD_HOME/UpdateCheck.ini"
fi
adb start-server
"$ANDROID_HOME/emulator/emulator" -avd UpdateCheck -no-window -no-snapshot -no-boot-anim -no-audio -gpu swiftshader_indirect -memory 3072 -port 5554 >emulator.log 2>&1 &
pid=$!
timeout 120 adb -s emulator-5554 wait-for-device
for i in {1..120}; do
  if [[ "$(adb -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r')" == 1 ]];then break;fi
  sleep 2
done
[[ "$(adb -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
[[ "$(adb -s emulator-5554 shell getprop ro.kernel.qemu | tr -d '\r')" == 1 || "$(adb -s emulator-5554 shell getprop ro.boot.qemu | tr -d '\r')" == 1 ]]
device=(adb -s emulator-5554 shell)
"${device[@]}" input keyevent KEYCODE_WAKEUP
"${device[@]}" wm dismiss-keyguard
"${device[@]}" settings put system screen_off_timeout 1800000
"${device[@]}" svc wifi disable
"${device[@]}" svc data disable
if [[ "$TEST_MODE" == check ]] && "${device[@]}" pm list packages com.android.chrome | tr -d '\r' | grep -Fx package:com.android.chrome;then
  "${device[@]}" pm disable-user --user 0 com.android.chrome
fi
"${device[@]}" dumpsys webviewupdate | sed -n '/Current WebView package/p'
echo ANDROID_INSTALLER_EMULATOR_READY
bash "$GITHUB_WORKSPACE/tests/android/install-ui/prepare.sh"
[[ "$TEST_MODE" == check || "$TEST_MODE" == chrome ]]
if python3 -u "$GITHUB_WORKSPACE/tests/android/install-ui/$TEST_MODE.py"; then
  exit 0
else
  result=$?
  if [[ "$PLATFORM_API" == 27 && "$TEST_MODE" == check ]]; then
    # The original failure remains the job result. This APK is separate and diagnostic only.
    python3 -u "$GITHUB_WORKSPACE/tests/android/install-ui/diagnose27.py" || true
  fi
  exit "$result"
fi
