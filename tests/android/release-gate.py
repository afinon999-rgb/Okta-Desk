import runpy
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
gate = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/verify-android-release.py"))

def blocked(function, *args):
    try:
        gate[function](*args)
    except ValueError:
        return
    raise AssertionError(function + " accepted incomplete verification")

apk = Path("app.apk")
member = Path("classes.dex")
good_scan = "app.apk: OK\nclasses.dex: OK\nScanned files: 2\nInfected files: 0\nKnown viruses: 123"
gate["check_scan"](good_scan, [apk, member])
blocked("check_scan", good_scan.replace("classes.dex: OK", ""), [apk, member])
blocked("check_scan", good_scan.replace("Infected files: 0", "Infected files: 1"), [apk, member])
blocked("check_scan", good_scan + "\nWARNING: incomplete", [apk, member])

finding = "example.js: Test-Signature FOUND"
failed_scan = subprocess.CompletedProcess(["clamscan"], 1, finding + "\n" + "clean.js: OK\n" * 300, "scan stopped")
with patch.object(subprocess, "run", return_value=failed_scan):
    try:
        gate["command"](["clamscan", "example.js"])
    except ValueError as error:
        assert finding in str(error) and "scan stopped" in str(error)
    else:
        raise AssertionError("Scanner findings must block packaging")

badging = "package: name='ru.oktabrew.desk'\nuses-permission: name='android.permission.INTERNET'"
tree = "  E: uses-permission (line=4)\n  E: application (line=5)"
gate["check_manifest"](badging, tree)
voice = badging + "\nuses-permission: name='android.permission.RECORD_AUDIO'"
voice_tree = tree + "\n  E: uses-permission (line=7)"
blocked("check_manifest", voice, voice_tree)
blocked("check_manifest", voice + "\nuses-feature: name='android.hardware.microphone'", voice_tree)
gate["check_manifest"](voice + "\nuses-feature-not-required: name='android.hardware.microphone'", voice_tree)
blocked("check_manifest", badging.replace("INTERNET", "READ_CONTACTS"), tree)
blocked("check_manifest", badging + "\nuses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'",
        tree + "\n  E: uses-permission (line=6)")
blocked("check_manifest", badging, tree + "\n  E: uses-permission-sdk-23 (line=6)")
for flag in ("debuggable", "testOnly"):
    blocked("check_manifest", badging, tree + "\n    A: android:" + flag + "(0x123)=true")

now = datetime(2026, 11, 21, 12, tzinfo=timezone.utc)

def no_lookup():
    raise AssertionError("Unnecessary DNS lookup")

def unavailable():
    raise ValueError("DNS lookup failed")

gate["fresh_daily"]("Build time: 18 Nov 2026 12:00 +0000", now, no_lookup)
blocked("fresh_daily", "Build time: 17 Nov 2026 11:59 +0000", now, no_lookup)
blocked("fresh_daily", "Build time: 21 Nov 2026 12:01 +0000", now, no_lookup)
extended = "Build time: 17 Nov 2026 12:00 +0000\nVersion: 28194"
gate["fresh_daily"](extended, now, lambda: "28194")
blocked("fresh_daily", extended, now, lambda: "28195")
blocked("fresh_daily", extended, now, unavailable)
blocked("fresh_daily", extended + "\nVersion: 28194", now, no_lookup)
blocked("fresh_daily", extended.splitlines()[0], now, no_lookup)

record = {"name": "current.cvd.clamav.net.", "type": 16}
answer = {**record, "data": "1.4.7:63:28194:1795892400:1:90:49192:339"}
dns = {"Status": 0, "TC": False, "Question": [record], "Answer": [answer]}
globals_ = gate["published_daily_version"].__globals__
for data in [answer["data"], '"' + answer["data"] + '"']:
    document = {**dns, "Answer": [{**answer, "data": data}]}
    with patch.dict(globals_, command=lambda *a, **kw: json.dumps(document)):
        assert gate["published_daily_version"]() == "28194"
for changes in [{"Status": 2}, {"TC": True}, {"Question": []}, {"Answer": []},
                {"Answer": [answer, answer]}, {"Answer": [{**answer, "name": "unrelated.example."}]},
                {"Answer": [{**answer, "type": 1}]}, {"Answer": [{**answer, "data": "1.4.7:63:unknown:123"}]}]:
    with patch.dict(globals_, command=lambda *a, **kw: json.dumps({**dns, **changes})):
        blocked("published_daily_version")
versions = "\n".join("Verified using " + v + " scheme (signing): true" for v in ("v1","v2","v3"))
identity = "Signer #1 certificate SHA-256 digest: " + gate["SIGNER"]
signature = versions + "\nNumber of signers: 1\n" + identity
gate["check_signature"](signature)
blocked("check_signature", signature.replace("v2 scheme", "other scheme"))
blocked("check_signature", signature.replace(gate["SIGNER"], "0" * 64))
blocked("check_signature", signature + "\n" + identity)

mobile = gate["MOBILE"]
pin = gate["MOBILE_SIGNER"]
assert pin != gate["SIGNER"] and len(bytes.fromhex(pin)) == 32
mobile_signature = signature.replace(gate["SIGNER"], pin)
gate["check_signature"](mobile_signature, mobile)
blocked("check_signature", signature, mobile)
blocked("check_signature", mobile_signature)
mobile_badging = badging.replace("ru.oktabrew.desk'", mobile + "'")
gate["check_manifest"](mobile_badging, tree, mobile)
blocked("check_manifest", badging, tree, mobile)
blocked("check_manifest", mobile_badging, tree)
assert gate["mobile_identity"]("2.0.0", 12)["file"] == "Okta-Desk-2.0.0.apk"
for name, code in (("2.0.0", 11), ("02.0.0", 12), ("2.0", 12), ("2.0.0", True)):
    blocked("mobile_identity", name, code)
assert gate["ARCHIVE_HASHES"]["Okta-Desk-1.8.0.apk"] == "68d82d358fd664c1b8f792d17d336b680233808b0b91d85ff43c6b907704057f"

links = json.loads((Path(__file__).resolve().parents[2] / "public/.well-known/assetlinks.json").read_text())
gate["check_mobile_domain_links"](links)
legacy_only = [link for link in links if link["target"]["package_name"] == gate["PACKAGE"]]
mobile_link, = [link for link in links if link["target"]["package_name"] == mobile]
blocked("check_mobile_domain_links", legacy_only)
blocked("check_mobile_domain_links", [mobile_link])
legacy_cert = bytes.fromhex(gate["SIGNER"]).hex(":").upper()
mobile_cert = bytes.fromhex(pin).hex(":").upper()
for invalid in ([pin], [legacy_cert], [mobile_cert, legacy_cert]):
    wrong = {**mobile_link, "target": {**mobile_link["target"], "sha256_cert_fingerprints": invalid}}
    blocked("check_mobile_domain_links", [*legacy_only, wrong])

registry = json.loads((Path(__file__).resolve().parents[2] / "android/archive.json").read_text())
pair = runpy.run_path(str(Path(__file__).with_name("install_release_pair.py")))
assert pair["previous_release"](registry, gate["PACKAGE"], 11, [])["versionCode"] == 10
previous_mobile = {"packageName": mobile, "versionCode": 12, "sha256": "a"*64}
legacy = {"versionCode": 11, "sha256": "b"*64}
items = [legacy, previous_mobile, {"packageName": mobile}, {**previous_mobile, "versionCode": 14}]
assert pair["previous_release"](items, mobile, 13, []) == previous_mobile
assert pair["previous_release"](items, mobile, 13, ["a"*64]) is None
