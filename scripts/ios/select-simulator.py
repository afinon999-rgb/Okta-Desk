"""Choose an installed simulator and the Xcode that can target it for this scheme."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def version(value):
    return tuple(int(part) for part in value.split("."))


def compatible_device(devices, destinations, family, sdk):
    # showdestinations includes placeholders and a separate list of ineligible devices.
    available = re.search(r'Available destinations for the "[^"]+" scheme:(.*?)(?:Ineligible destinations|\Z)',
                          destinations, re.S)
    ids = set()
    for row in available[1].splitlines() if available else ():
        if re.search(r'platform:\s*iOS Simulator\s*,', row):
            found = re.search(r'\bid:\s*([0-9a-fA-F-]{36})\s*[,}]', row)
            if found:
                ids.add(found[1].upper())
    matches = []
    for runtime, models in devices.items():
        suffix = re.search(r'\.iOS-(\d+(?:-\d+)*)$', runtime)
        if not suffix:
            continue
        os_version = version(suffix[1].replace("-", "."))
        for model in models:
            name, udid = model["name"], model["udid"]
            if udid.upper() not in ids or not model.get("isAvailable", True) or not name.startswith(family + " "):
                continue
            standard = bool(re.fullmatch(r'iPhone \d+|iPad \(.+\)', name))
            rank = (os_version, os_version[:2] == sdk[:2], standard)
            matches.append((rank, name, udid))
    return max(matches, default=None)


def output(developer, *args, include_stderr=False):
    result = subprocess.run(["xcrun", *args], env=dict(os.environ, DEVELOPER_DIR=str(developer)),
                            capture_output=True, text=True, timeout=75)
    if result.returncode:
        raise ValueError((result.stderr or result.stdout).strip()[-420:])
    return result.stdout + result.stderr if include_stderr else result.stdout


def select(project, family):
    default = Path(subprocess.check_output(["xcode-select", "-p"], text=True).strip()).resolve()
    developers = {app.resolve() / "Contents/Developer" for app in Path("/Applications").glob("Xcode*.app")}
    developers.add(default)
    toolchains = []
    for developer in sorted(developers):
        try:
            sdk = version(output(developer, "--sdk", "iphonesimulator", "--show-sdk-version").strip())
            toolchains.append((sdk, developer == default, developer))
        except (ValueError, subprocess.TimeoutExpired) as error:
            print(f"{developer}: {error}", file=sys.stderr)
    best = None
    for sdk, _, developer in sorted(toolchains, reverse=True):
        try:
            devices = json.loads(output(developer, "simctl", "list", "devices", "available", "-j"))["devices"]
            targets = output(developer, "xcodebuild", "-project", project, "-scheme", "Keyboard", "-showdestinations",
                             include_stderr=True)
            device = compatible_device(devices, targets, family, sdk)
        except (ValueError, subprocess.TimeoutExpired) as error:
            print(f"{developer}: {error}", file=sys.stderr)
            continue
        if device:
            rank, name, udid = device
            if best is None or rank > best[0]:
                best = (rank, name, udid, developer, sdk)
            if rank[1]:
                break
        else:
            print(f"{developer}: Keyboard has no available {family} simulator", file=sys.stderr)
    if not best:
        sys.exit(f"No installed Xcode lists an available {family} simulator for the Keyboard scheme")
    (runtime, _, _), name, udid, developer, sdk = best
    print(f"{name}, iOS {'.'.join(map(str,runtime))}, SDK {'.'.join(map(str,sdk))}, {developer}", file=sys.stderr)
    print(f"DEVELOPER_DIR={developer}")
    print(f"OKTA_IOS_SIMULATOR_UDID={udid}")


if __name__ == "__main__":
    select(*sys.argv[1:])
