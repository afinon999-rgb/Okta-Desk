"""Verify the exact release packages before they are embedded in a production build."""
import argparse
import hashlib
import json
import os
import re
import runpy
import stat
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "ru.oktabrew.desk"
SIGNER = "8b811201cca6601855731f08d65c0ef71862368935beeaf41611f2b24446ea91"
MOBILE = "ru.oktabrew.desk.mobile"
MOBILE_SIGNER = "fe315aeb41d54d5f85c83d1208588b674bf7c0d9917abcdb25abfce89e38c5d9"
SIGNERS = {PACKAGE: SIGNER, MOBILE: MOBILE_SIGNER}
# Archived binaries have different source trees. Adding a historic release requires review.
ARCHIVE_HASHES = {
    "Okta-Desk-2.0.9.apk": "c37829ff2a51b2566cad83e692509a05bfa68c664c08c27e298e4fe7ea8651ab",
    "Okta-Desk-2.0.7.apk": "5510738b42db8d1fddc23ad21c0e49b4dc4eb5616b340533eabee527534c1e01",
    "Okta-Desk-2.0.6.apk": "05fa908c60cdc9f89c149da79bae8166b20689ef2ab427af6a0df380e22dd365",
    "Okta-Desk-2.0.5.apk": "75d5b942f6d61ff3634db105afe4633cdffc76425126e081b99c29f5f92129a2",
    "Okta-Desk-2.0.4.apk": "66ec68be875f92029e0aeb004687a2b507b8017082080e7fcada42f8f6a7fe36",
    "Okta-Desk-2.0.3.apk": "6f9a6eae8baab7796717355da62e79bc532c7d5eec253d0462f124fb49373d53",
    "Okta-Desk-2.0.2.apk": "98de7ccedc1842c9bfaa43a133d7b90c401afc943936c024d0c523a2f707a925",
    "Okta-Desk-2.0.0.apk": "3e4727d4bde5cb658d9f79fce010d3c2bcb67cfc1a2cdf8384dde92e94bae3f4",
    "Okta-Desk-1.8.0.apk": "68d82d358fd664c1b8f792d17d336b680233808b0b91d85ff43c6b907704057f",
    "Okta-Desk-1.7.1.apk": "14a4a1856b75724cef63ee1ff9cb1ef57cbeb554eca15b8544ab652d7578f1f0",
    "Okta-Desk-1.6.0.apk": "b293ee870bc81805f45b0ecf7cb5ca600734a97079eeca2d75f207f898cd23b2",
    "Okta-Desk-1.5.0.apk": "a1f6cff37998f6c81221b3e25b431fc1e93657159d0610b2256149c5f2a503ce",
    "Okta-Desk-1.4.0.apk": "05ec1e185b5ed308d9b56289111ea810e40ea404e591fb3b07969ad623cf6ff9",
    "Okta-Desk-1.3.0.apk": "00cce3c60fb0f5b3138d3b033b3b2d01ff1a121dd53966bafc0bab484abc022c",
    "Okta-Desk-1.0.0.apk": "020bdacb9cd204307d62e93f3f2bfb6dca34c536d1b3f708966d1f82bf81c94e",
    "Okta-Desk-1.1.0.apk": "2620cfe3e57482920a754637f7c5d4929849091b07af6bd77e7bef4a42b37d78",
    "Okta-Desk-1.1.1.apk": "be9725cdb40e2dc271f581d7de0a3c5821fe54dd4e99547a185e2a254ec3457d",
}
INTERNET = "android.permission.INTERNET"
NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS"
MICROPHONE = "android.permission.RECORD_AUDIO"
FIREBASE_PERMISSIONS = {"android.permission.ACCESS_NETWORK_STATE", "android.permission.WAKE_LOCK",
                        "com.google.android.c2dm.permission.RECEIVE"}
MIB = 1024 * 1024
DAILY_MAX_DAYS = 4
DAILY_RECORD = "current.cvd.clamav.net."


def require(condition, message):
    if not condition:
        raise ValueError(message)


def command(args, timeout=180):
    result = subprocess.run(args, capture_output=True, text=True, errors="replace", timeout=timeout,
                            env=dict(os.environ, LC_ALL="C"))
    if result.returncode or result.stderr.strip():
        tool = Path(args[0]).name
        detail = (result.stderr or result.stdout)[-2000:]
        if tool == "clamscan":
            # The summary and hundreds of OK lines can push actual findings out of the tail.
            findings = [line for line in result.stdout.splitlines() if line.endswith(" FOUND")]
            if findings:
                detail = "\n".join(findings) + "\n" + detail
        raise ValueError(f"{tool} failed: {detail}")
    return result.stdout


def build_tool(name):
    directory = os.environ.get("ANDROID_BUILD_TOOLS_DIR")
    return str(Path(directory) / name) if directory else name


def check_signature(output, package=PACKAGE):
    signers = re.findall(r"^Signer #\d+ certificate SHA-256 digest: (\S+)$", output, re.M)
    require("Number of signers: 1" in output.splitlines() and signers == [SIGNERS[package]],
            "Unexpected signing identity")
    for scheme in ("v1", "v2", "v3"):
        require(re.search(rf"^Verified using {scheme} scheme [^\n]+: true$", output, re.M),
                f"Missing {scheme} signature verification")


def check_manifest(badging, tree, expected_package=PACKAGE):
    package = re.findall(r"^package: name='([^']+)'", badging, re.M)
    require(package == [expected_package], "Wrong package ID")
    permissions = []
    for line in badging.splitlines():
        if line.startswith(("uses-permission", "uses-implied-permission")):
            match = re.fullmatch(r"(?:uses-permission(?:-sdk-\d+)?|uses-implied-permission): name='([^']+)'(?: .*)?", line)
            require(match, "Unrecognized permission declaration")
            permissions.append(match.group(1))
    version = re.search(r"^package: name='[^']+' versionCode='(\d+)'", badging, re.M)
    firebase = expected_package == MOBILE and version and int(version[1]) >= 14
    installer = expected_package == MOBILE and version and int(version[1]) >= 15
    allowed = {INTERNET, NOTIFICATIONS, MICROPHONE} | (FIREBASE_PERMISSIONS if firebase else set()) | ({"android.permission.REQUEST_INSTALL_PACKAGES"} if installer else set())
    require(set(permissions) <= allowed, "Unreviewed permissions")
    if firebase:
        require(set(permissions) == allowed and len(permissions) == len(allowed), "Unexpected Firebase permissions")
        runpy.run_path(str(ROOT / 'android/mobile/sign.py'))['check_notification_components'](tree, bool(installer), int(version[1]) >= 21)
    if MICROPHONE in permissions:
        require(any(line.strip() == "uses-feature-not-required: name='android.hardware.microphone'"
                    for line in badging.splitlines()),
                "Devices without a microphone must still be able to install Okta-Desk")
    # Also count declarations in the compiled manifest. Some SDK tools omit SDK-qualified
    # permissions from badging or normalize their names.
    declarations = re.findall(r"^\s*E: uses-permission(?:-sdk-\w+)? ", tree, re.M)
    require(len(declarations) == len(permissions), "Incomplete permission inspection")
    for attribute in ("debuggable", "testOnly"):
        values = re.findall(rf"^\s*A: [^\n]*:{attribute}\([^)]*\)=([^\n]+)", tree, re.M)
        require(all(value == "false" for value in values), f"{attribute} package cannot ship")
    require(re.search(r"^\s*E: application ", tree, re.M), "Application manifest missing")
    return sorted(set(permissions))


# This lightweight client has one DEX, compiled Android resources and no bundled
# native libraries or separately downloaded executable modules.
MEMBER = re.compile(r"(?:AndroidManifest\.xml|classes\.dex|resources\.arsc|"
                    r"META-INF/(?:MANIFEST\.MF|OKTA-DES\.(?:SF|RSA))|"
                    r"res/(?:[a-zA-Z0-9_-]+/)+[a-zA-Z0-9_-]+(?:\.xml|(?:\.9)?\.png))")


def unpack_for_scan(apk, destination):
    files = []
    seen = set()
    with zipfile.ZipFile(apk) as archive:
        members = archive.infolist()
        require(1 <= len(members) <= 512 and sum(m.file_size for m in members) <= 48 * MIB,
                "APK exceeds ZIP inspection limits")
        for entry in members:
            name = entry.orig_filename
            require(MEMBER.fullmatch(name) and name not in seen, "Unexpected or duplicate APK member")
            require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)
                    and not entry.flag_bits & 1 and 0 < entry.file_size <= 24 * MIB,
                    "Unsupported APK member")
            seen.add(name)
            file = destination / name
            file.parent.mkdir(parents=True, exist_ok=True)
            # read() validates the member's CRC before we submit it to the scanner.
            content = archive.read(entry)
            require(len(content) == entry.file_size, "Incomplete APK member")
            file.write_bytes(content)
            files.append(file)
    require({"AndroidManifest.xml", "classes.dex", "resources.arsc"} <= seen, "Missing application components")
    return files


def published_daily_version():
    # Query the publisher's TXT record through a fixed TLS-authenticated DNS resolver.
    # A failed or incomplete lookup must never extend the normal release window.
    raw = command(["curl", "--disable", "--proto", "=https", "--fail", "--silent", "--show-error",
                   "--max-time", "8", "--max-filesize", "16384",
                   "https://dns.google/resolve?name=current.cvd.clamav.net&type=TXT"], timeout=12)
    reply = json.loads(raw)
    require(isinstance(reply, dict) and reply.get("Status") == 0 and reply.get("TC") is False
            and reply.get("Question") == [{"name": DAILY_RECORD, "type": 16}],
            "ClamAV daily DNS query failed or was truncated")
    answers = reply.get("Answer")
    require(isinstance(answers, list) and len(answers) == 1 and isinstance(answers[0], dict),
            "Expected one ClamAV daily TXT answer")
    answer = answers[0]
    require(answer.get("type") == 16 and answer.get("name") == DAILY_RECORD
            and isinstance(answer.get("data"), str), "Incorrect ClamAV daily TXT answer")
    data = answer["data"]
    if data.startswith('"') and data.endswith('"'):
        data = data[1:-1]
    fields = re.fullmatch(r"[0-9]+(?:\.[0-9]+)+:[0-9]+:([1-9][0-9]*)(?::[0-9]+)+", data)
    require(fields, "Invalid ClamAV published daily version record")
    return fields[1]


def fresh_daily(report, now, lookup=published_daily_version):
    match = re.search(r"^Build time: (.+)$", report, re.M)
    require(match, "Missing verified daily database timestamp")
    timestamp = datetime.strptime(match.group(1), "%d %b %Y %H:%M %z")
    age = now - timestamp
    require(timedelta(0) <= age <= timedelta(days=DAILY_MAX_DAYS),
            "ClamAV daily database is stale or dated in the future")
    if age > timedelta(hours=72):
        versions = re.findall(r"^Version: ([1-9][0-9]*)$", report, re.M)
        require(len(versions) == 1, "Missing verified ClamAV daily version")
        require(lookup() == versions[0], "Signed ClamAV daily differs from the published version")
        print(f"ClamAV daily {versions[0]} is {age} old and matches {DAILY_RECORD}", file=sys.stderr)


def databases():
    setting = os.environ.get("CLAMAV_DB_DIR")
    candidates = [Path(setting)] if setting else [Path("/var/lib/clamav"), Path("/usr/local/share/clamav")]
    directory = next((d for d in candidates if d.is_dir()), None)
    require(directory, "ClamAV definitions unavailable; set CLAMAV_DB_DIR")
    selected = []
    for name in ("main", "daily", "bytecode"):
        files = [directory / (name + ext) for ext in (".cvd", ".cld") if (directory / (name + ext)).is_file()]
        require(len(files) == 1, f"A single official {name} database is required")
        report = command(["sigtool", "--info", str(files[0])])
        require("Verification OK." in report.splitlines(), f"Invalid {name} database")
        if name == "daily":
            fresh_daily(report, datetime.now(timezone.utc))
        selected.append(files[0])
    return selected


def check_scan(output, files):
    lines = set(output.splitlines())
    require(all(f"{file}: OK" in lines for file in files), "Scanner did not clear every APK and member")
    require(f"Scanned files: {len(files)}" in lines and "Infected files: 0" in lines
            and re.search(r"^Known viruses: [1-9]\d*$", output, re.M)
            and not re.search(r"(?im)\b(?:error|warning|skipped|excluded|timeout)\b", output),
            "Incomplete scan or detection")


def scan(files):
    dbs = databases()
    args = ["clamscan", "--official-db-only=yes", f"--fail-if-cvd-older-than={DAILY_MAX_DAYS}",
            "--allmatch=yes", "--detect-pua=yes", "--alert-exceeds-max=yes",
            "--alert-encrypted=yes", "--scan-archive=yes"]
    certificate_dir = os.environ.get("CVD_CERTS_DIR")
    if certificate_dir:
        args.append("--cvdcertsdir=" + certificate_dir)
    # Supply one isolated database directory. Multiple --database arguments cause
    # clamscan's age check to inspect the older base database in isolation.
    with tempfile.TemporaryDirectory(prefix="okta-clam-db-") as tmp:
        directory = Path(tmp)
        for db in dbs:
            (directory / db.name).symlink_to(db.resolve())
            for signature in db.parent.glob(db.stem + "-*.cvd.sign"):
                (directory / signature.name).symlink_to(signature.resolve())
        report = command([*args, "--database=" + str(directory), *map(str, files)], timeout=600)
    check_scan(report, files)


def mobile_identity(name, code):
    require(isinstance(name, str) and re.fullmatch(r"(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}", name),
            "Invalid Mobile versionName")
    require(type(code) is int and 12 <= code <= 2100000000, "Invalid Mobile versionCode")
    return {"packageName": MOBILE, "file": f"Okta-Desk-{name}.apk", "versionName": name, "versionCode": code}


def check_mobile_domain_links(links):
    for package, pin in SIGNERS.items():
        relevant = [entry["target"] for entry in links
                    if "delegate_permission/common.handle_all_urls" in entry.get("relation", [])
                    and entry.get("target", {}).get("namespace") == "android_app"
                    and entry["target"].get("package_name") == package]
        pins = {value for target in relevant for value in target.get("sha256_cert_fingerprints", [])}
        require(pins == {bytes.fromhex(pin).hex(":").upper()}, f"Incorrect domain association for {package}")


def verify(input_paths, candidate=None):
    require(input_paths, "Supply the APKs selected for distribution")
    current = candidate or json.loads((ROOT / "android/release.json").read_text())
    if not candidate:
        check_mobile_domain_links(json.loads((ROOT / "public/.well-known/assetlinks.json").read_text()))
    archive = json.loads((ROOT / "android/archive.json").read_text())
    by_file = {item["file"]: item for item in archive}
    by_file[current["file"]] = current
    if candidate:
        require(len(input_paths) == 1 and Path(input_paths[0]).name == candidate["file"],
                "Expected the named Mobile APK for this version")
    artifacts, scan_files = [], []
    with tempfile.TemporaryDirectory(prefix="okta-desk-release-") as temporary:
        for index, path in enumerate(map(Path, input_paths)):
            require(re.fullmatch(r"Okta-Desk-\d+\.\d+\.\d+\.apk", path.name), "Unexpected APK filename")
            directory = Path(temporary) / str(index)
            directory.mkdir()
            # Every independent tool sees the same snapshot, even if the original path changes.
            snapshot = directory / path.name
            require(path.is_file() and path.stat().st_size <= 24 * MIB, "APK exceeds inspection limit")
            with path.open("rb") as src, snapshot.open("xb") as dst:
                content = src.read(24 * MIB + 1)
                require(0 < len(content) <= 24 * MIB, "APK exceeds inspection limit")
                dst.write(content)
            digest = hashlib.sha256(content).hexdigest()
            require(path.name in by_file, "Unregistered APK")
            item = by_file[path.name]
            package = item.get("packageName", PACKAGE)
            require(package in SIGNERS, "Unreviewed Android package")
            if not candidate:
                require(item["sha256"] == digest and item["signerSha256"] == SIGNERS[package], "Registry identity mismatch")
            if path.name != current["file"]:
                require(ARCHIVE_HASHES.get(path.name) == digest, "Unreviewed archived APK")
            members = unpack_for_scan(snapshot, directory / "members")
            check_signature(command([build_tool("apksigner"), "verify", "-Werr", "--verbose", "--print-certs", str(snapshot)]), package)
            badging = command([build_tool("aapt2"), "dump", "badging", str(snapshot)])
            tree = command([build_tool("aapt2"), "dump", "xmltree", str(snapshot), "--file", "AndroidManifest.xml"])
            permissions = check_manifest(badging, tree, package)
            expected_permissions = {INTERNET, NOTIFICATIONS, MICROPHONE}
            rebuild = [sys.executable, str(ROOT / "scripts/verify-android-source.py")]
            if package == MOBILE:
                identity = mobile_identity(item["versionName"], item["versionCode"])
                require(path.name == identity["file"], "Mobile filename mismatch")
                expected = f"package: name='{MOBILE}' versionCode='{identity['versionCode']}' versionName='{identity['versionName']}'"
                require(any(line == expected or line.startswith(expected + " ") for line in badging.splitlines()),
                        "Manifest differs from the requested Mobile version")
                require("networkSecurityConfig(" not in tree, "Local rehearsal trust configuration cannot ship")
                rebuild += ["--mobile", identity["versionName"], str(identity["versionCode"])]
                if identity['versionCode'] >= 14:
                    expected_permissions |= FIREBASE_PERMISSIONS
                if identity['versionCode'] >= 15:
                    expected_permissions.add('android.permission.REQUEST_INSTALL_PACKAGES')
            if path.name == current["file"]:
                require(set(permissions) == expected_permissions, "Unexpected current client permissions")
                # R8 can exceed the default command timeout on constrained release runners.
                command([*rebuild, str(snapshot)], timeout=600)
            elif package == MOBILE or path.name in ("Okta-Desk-1.8.0.apk", "Okta-Desk-1.7.1.apk"):
                require(set(permissions) == expected_permissions, "Unexpected archived client permissions")
            elif path.name == "Okta-Desk-1.6.0.apk":
                require(permissions == [INTERNET, NOTIFICATIONS], "Unexpected archived 1.6 permissions")
            else:
                require(set(permissions) <= {INTERNET}, "Unexpected archived client permissions")
            scan_files.extend([snapshot, *members])
            artifacts.append({"file": path.name, "sha256": digest, "permissions": permissions,
                              "packageName": package, "signerSha256": SIGNERS[package],
                              "scannedFiles": 1 + len(members)})
        scan(scan_files)
    return {"artifacts": artifacts}


if __name__ == "__main__":
    try:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--mobile-candidate", nargs=2, metavar=("VERSION_NAME", "VERSION_CODE"))
        parser.add_argument("apks", nargs="+", type=Path)
        options = parser.parse_args()
        candidate = None
        if options.mobile_candidate:
            name, code = options.mobile_candidate
            candidate = mobile_identity(name, int(code))
        print(json.dumps(verify(options.apks, candidate)))
    except (ValueError, KeyError, OSError, RuntimeError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        sys.exit(f"Android release blocked: {error}")
