#!/bin/bash
# Test-only, unsigned source prepared in private scratch. Never export this build.
set -euo pipefail
umask 077
cd "$GITHUB_WORKSPACE"
private=$(mktemp -d "$RUNNER_TEMP/diagnostics.XXXXXXXX")
trap 'rm -rf -- "$private"' EXIT
[[ "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1 || "$(adb shell getprop ro.boot.qemu | tr -d '\r')" = 1 ]]
cp -R android "$private/android"
export DESK_ANDROID_MAVEN_CACHE="$GITHUB_WORKSPACE/.sites-runtime/android-maven"
export ANDROID_BUILD_TOOLS_DIR="$ANDROID_HOME/build-tools/35.0.0" ANDROID_PLATFORM="$ANDROID_HOME/platforms/android-35"
if [ ! -x "$ANDROID_BUILD_TOOLS_DIR/apksigner" ] || [ ! -e "$ANDROID_PLATFORM/android.jar" ]; then
 "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platforms;android-35" "build-tools;35.0.0" >/dev/null
fi
python3 - "$private/android/mobile/push/DeskPushActivity.java" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1])
s=p.read_text()
before='catch (Exception error) { showOnScreen(message(error)); }'
assert s.count(before)==1
p.write_text(s.replace(before,'''catch (Throwable error) {
                for (Throwable cause=error;cause!=null;cause=cause.getCause()) {
                    android.util.Log.i("OktaStand", "type "+cause.getClass().getName());
                    String text=String.valueOf(cause.getMessage());
                    for (String kind : new String[]{"SERVICE_NOT_AVAILABLE","FIS_AUTH_ERROR","AUTHENTICATION_FAILED","INVALID_SENDER","INTERNAL_SERVER_ERROR","TOO_MANY_REGISTRATIONS","MISSING_INSTANCEID_SERVICE","BAD_CONFIG","Default FirebaseApp","Missing required dependency","Firebase Messaging component is not present","API key","Firebase Installations Service","not initialized","already exists","INSTANCE_ID_RESET","PHONE_REGISTRATION_ERROR"}) {
                        if (text.contains(kind)) android.util.Log.i("OktaStand","category "+kind);
                    }
                    int i=0;
                    for (StackTraceElement frame:cause.getStackTrace()) {
                        android.util.Log.i("OktaStand","frame "+frame.getClassName()+"."+frame.getMethodName()+" "+frame.getLineNumber());
                        if(++i==8) break;
                    }
                }
                showOnScreen("Телефон пока не подключился.");
            }'''))
PY
python3 "$private/android/mobile/build.py" --version-name 2.0.2 --version-code 14 "$private/diagnosis.apk"
export TEST_PASS="$(openssl rand -hex 18)"
keytool -genkeypair -alias stand -keystore "$private/key.p12" -storepass:env TEST_PASS -keyalg RSA -keysize 2048 -validity 1 -dname CN=Disposable
"$ANDROID_BUILD_TOOLS_DIR/apksigner" sign --ks "$private/key.p12" --ks-pass env:TEST_PASS "$private/diagnosis.apk"
unset TEST_PASS
adb uninstall ru.oktabrew.desk.mobile
adb install -g -t "$private/diagnosis.apk"
python3 tests/android/stand/fixture.py reissue
python3 tests/android/stand/fixture.py pair || true
adb logcat -d -s OktaStand:I -v raw | grep -E '^(frame|type|category) [A-Za-z0-9._$ -]{1,200}$' || true
