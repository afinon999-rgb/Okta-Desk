"""Rehearse coexistence and a Mobile upgrade on a fresh, explicitly selected test emulator."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time


OLD = "ru.oktabrew.desk"
NEW = "ru.oktabrew.desk.mobile"
OLD_SHA = "68d82d358fd664c1b8f792d17d336b680233808b0b91d85ff43c6b907704057f"


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--port", type=int, default=5037)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--official", type=Path, required=True)
    parser.add_argument("--first", type=Path, required=True)
    parser.add_argument("--next", type=Path, required=True)
    parser.add_argument("--next-code", type=int, choices=(13, 14, 15, 16, 17, 18, 19, 20, 21, 22), default=13)
    parser.add_argument("--receipts", type=Path, required=True)
    parser.add_argument("--webview-timeout", type=int, default=90, help="Seconds allowed for each WebView proof")
    parser.add_argument("--fixture-port", type=int, default=8443, help="Port of this run's private loopback fixture")
    args = parser.parse_args()
    require(1 <= args.webview_timeout <= 900, "WebView deadline must be between 1 and 900 seconds")
    require(1 <= args.fixture_port <= 65535, "Invalid loopback fixture port")
    require(re.fullmatch(r"emulator-\d+", args.serial), "Select a dedicated local test emulator")
    require(hashlib.sha256(args.official.read_bytes()).hexdigest() == OLD_SHA, "Expected the original signed 1.8.0")
    require(args.receipts.is_file() and args.receipts.stat().st_size == 0, "Start a new loopback fixture first")

    def adb(*command):
        return subprocess.check_output([args.adb, "-P", str(args.port), "-s", args.serial, *command],
                                       text=True, timeout=160).strip()

    def state(package):
        text = adb("shell", "dumpsys", "package", package)
        def field(pattern):
            entry = re.search(pattern, text)
            require(entry, "Package state missing for " + package)
            return entry[1]
        return {"uid":field(r"\b(?:userId|appId)=(\d+)"), "first":field(r"firstInstallTime=([^\r\n]+)"),
                "version":int(field(r"\bversionCode=(\d+)")),
                "microphone":bool(re.search(r"android\.permission\.RECORD_AUDIO: granted=true", text))}

    def check_fixture(version):
        adb("shell", "am", "start", "-W", "-n", NEW + "/.DeskActivity")
        deadline = time.monotonic() + args.webview_timeout
        while time.monotonic() < deadline:
            for line in args.receipts.read_text().splitlines():
                data = json.loads(line)
                if data["build"] == version:
                    require(data["preference"] and data["attachment"], "Local synthetic data lost")
                    return
            time.sleep(1)
        raise RuntimeError("The Android WebView did not confirm the expected test records")

    require(adb("shell", "getprop", "ro.kernel.qemu") == "1" or adb("shell", "getprop", "ro.boot.qemu") == "1",
            "This rehearsal is restricted to emulators")
    require(adb("shell", "getprop", "sys.boot_completed") == "1", "Wait for the emulator to boot")
    packages = set(adb("shell", "pm", "list", "packages").splitlines())
    require(all("package:" + p not in packages for p in (OLD, NEW)), "Both packages must be absent on the fresh emulator")
    adb("shell", "svc", "wifi", "disable")
    # Wi-Fi-only AOSP images do not expose the telephony service.
    if adb("shell", "service", "check", "phone").endswith(": found"):
        adb("shell", "svc", "data", "disable")
    adb("reverse", "tcp:8443", f"tcp:{args.fixture_port}")
    require("Success" in adb("install", str(args.official)), "Legacy install failed")
    adb("shell", "pm", "grant", OLD, "android.permission.RECORD_AUDIO")
    old_before = state(OLD)
    require(old_before["version"] == 11 and old_before["microphone"], "Missing legacy marker")
    require("Success" in adb("install", "-t", str(args.first)), "Separate install failed")
    if int(adb("shell", "getprop", "ro.build.version.sdk")) >= 33:
        adb("shell", "pm", "grant", NEW, "android.permission.POST_NOTIFICATIONS")
    check_fixture(12)
    before = state(NEW)
    require(before["version"] == 12 and before["uid"] != old_before["uid"], "Expected distinct package sandboxes")
    require("Success" in adb("install", "-r", "-t", str(args.next)), "Mobile update failed")
    check_fixture(args.next_code)
    after = state(NEW)
    require(after["version"] == args.next_code and (before["uid"], before["first"]) == (after["uid"], after["first"]),
            "The Mobile APK was not upgraded in place")
    require(state(OLD) == old_before, "Legacy package state changed")
    print(json.dumps({"android":adb("shell", "getprop", "ro.build.version.release"), "legacyVersion":11,
                      "mobileVersions":[12,args.next_code], "legacyRetained":True, "inPlaceMobileUpdate":True,
                      "committedPreferenceRetained":True, "indexedDbRetained":True}))


if __name__ == "__main__":
    main()
