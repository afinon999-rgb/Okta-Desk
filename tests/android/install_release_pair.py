"""Install the exact candidate on an empty CI emulator and check the package Android upgraded."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

LEGACY = "ru.oktabrew.desk"
MOBILE = "ru.oktabrew.desk.mobile"
PREVIOUS_SHA = "68d82d358fd664c1b8f792d17d336b680233808b0b91d85ff43c6b907704057f"

def require(value, message):
    if not value:
        raise ValueError(message)

def adb(*args):
    return subprocess.check_output(["adb", *args], text=True, timeout=120).strip()

def identity(package):
    raw = adb("shell", "dumpsys", "package", package)
    def field(pattern):
        result = re.search(pattern, raw)
        require(result, f"Missing installed package field for {package}")
        return result[1]
    return (field(r"\b(?:userId|appId)=(\d+)"), field(r"firstInstallTime=([^\r\n]+)"),
            int(field(r"\bversionCode=(\d+)")))

def checked(path, expected):
    require(path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == expected,
            "The supplied APK differs from the verified release")
    return str(path)

def archived_file(item):
    require(re.fullmatch(r"Okta-Desk-\d+\.\d+\.\d+\.apk", item["file"]), "Unknown archive name")
    return checked(Path("android/artifacts") / item["file"], item["sha256"])

def previous_release(archive, package, version_code, withdrawn):
    # Early archives predate the versionCode field. Keep their downloads without
    # treating missing metadata as evidence of a compatible upgrade baseline.
    return max((x for x in archive if x.get("packageName", LEGACY) == package
                and type(x.get("versionCode")) is int and 0 < x["versionCode"] < version_code
                and x["sha256"] not in withdrawn),
               key=lambda x:x["versionCode"], default=None)

def main(candidate):
    release = json.loads(Path("android/release.json").read_text())
    archive = json.loads(Path("android/archive.json").read_text())
    withdrawn = json.loads(Path("android/quarantine.json").read_text())
    package = release.get("packageName", LEGACY)
    require(package in (LEGACY, MOBILE) and release["sha256"] not in withdrawn, "Unknown or withdrawn release")
    apk = checked(candidate, release["sha256"])
    require(adb("shell", "getprop", "ro.boot.qemu") == "1" or adb("shell", "getprop", "ro.kernel.qemu") == "1",
            "A fresh emulator is required")
    installed = adb("shell", "pm", "list", "packages").splitlines()
    require(all("package:" + q not in installed for q in (LEGACY, MOBILE)), "Expected unused test packages")
    old_state = None
    if package == MOBILE:
        require(PREVIOUS_SHA not in withdrawn, "Legacy coexistence test needs a reviewed baseline")
        adb("install", checked(Path("android/artifacts/Okta-Desk-1.8.0.apk"), PREVIOUS_SHA))
        old_state = identity(LEGACY)
        require(old_state[2] == 11, "Unexpected legacy baseline")
    previous = previous_release(archive, package, release["versionCode"], withdrawn)
    before = None
    if previous:
        adb("install", archived_file(previous))
        before = identity(package)
        require(before[2] == previous["versionCode"], "Installed baseline differs")
    adb("install", "-r", "-g", apk)
    after = identity(package)
    require(after[2] == release["versionCode"], "Android did not install the requested version")
    require(before is None or before[:2] == after[:2], "The update replaced the installation")
    if old_state:
        require(old_state == identity(LEGACY) and old_state[0] != after[0], "Legacy installation changed")
    result = adb("shell", "am", "start", "-W", "-n", package + "/.DeskActivity")
    require("Status: ok" in result, "The installed application did not launch")
    print(f"OKTA_ANDROID_PACKAGE_STARTED {package} {after[2]} previous={before[2] if before else 'first'}")

if __name__ == "__main__":
    main(Path(sys.argv[1]))
