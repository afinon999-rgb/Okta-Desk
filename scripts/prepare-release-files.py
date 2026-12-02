"""Validate the exact GitHub Actions archive and copy only the three distribution files."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile
import zipfile


def blob(commit, path):
    return subprocess.check_output(["git", "show", f"{commit}:{path}"])


def require(condition, message):
    if not condition:
        raise ValueError(message)


def prepare(archive, output, source, version):
    require(re.fullmatch(r"[0-9a-f]{40}", source) and re.fullmatch(r"[1-9][0-9]{0,8}", version), "Unexpected release identity")
    release = json.loads(blob(source, "android/release.json"))
    apk = release["file"]
    require(re.fullmatch(r"Okta-Desk-[0-9]+\.[0-9]+\.[0-9]+\.apk", apk), "Unexpected APK name")
    kit = f"Okta-Desk-REG-RU-web{version}.tar.gz"
    names = {apk, kit, "RELEASE.md", "SHA256SUMS.txt", "desk-version.json"}
    with zipfile.ZipFile(archive) as zipped:
        entries = zipped.infolist()
        require(len(entries) == len(names) and set(zipped.namelist()) == names, "Unexpected artifact contents")
        require(all(stat.S_IFMT(e.external_attr >> 16) in (0, stat.S_IFREG) and not e.flag_bits & 1 for e in entries),
                "Unexpected archive member type")
        require(sum(e.file_size for e in entries) <= 16 * 1024**2, "Artifact too large")
        files = {name: zipped.read(name) for name in names}

    apk_hash = hashlib.sha256(files[apk]).hexdigest()
    kit_hash = hashlib.sha256(files[kit]).hexdigest()
    require(files["SHA256SUMS.txt"] == f"{apk_hash}  {apk}\n{kit_hash}  {kit}\n".encode(), "Unexpected release checksums")
    require(apk_hash == release["sha256"] == release["scan"]["sha256"] and release["scan"]["detections"] == 0,
            "Unapproved APK checksum")
    require(files[apk] == blob(source, "android/artifacts/" + apk), "APK differs from source")
    for commit in (source, "HEAD"):
        require(apk_hash not in json.loads(blob(commit, "android/quarantine.json")), "APK is quarantined")

    with gzip.GzipFile(fileobj=io.BytesIO(files[kit])) as compressed:
        expanded = compressed.read(96 * 1024**2 + 1)
    require(len(expanded) <= 96 * 1024**2, "Unpacked release exceeds size limit")
    with tarfile.open(fileobj=io.BytesIO(expanded), mode="r:") as tar:
        matches = [m for m in tar.getmembers() if m.name == "dist/client/desk-version.json"]
        require(len(matches) == 1 and matches[0].isreg() and matches[0].size <= 1024, "Missing client descriptor")
        require(tar.extractfile(matches[0]).read() == files["desk-version.json"], "Client descriptor differs")
    require(re.fullmatch(rb'\{"build":"[0-9a-f]{64}"\}\n', files["desk-version.json"]), "Invalid client descriptor")
    notes = files["RELEASE.md"].decode("utf-8")
    report = f'{os.environ["GITHUB_SERVER_URL"]}/{os.environ["GITHUB_REPOSITORY"]}/actions/runs/{os.environ["RUN_ID"]}'
    require(f"`{source}`" in notes and f"({report})" in notes, "Release report refers to a different verification")

    output.mkdir(mode=0o700)
    for name in (kit, "SHA256SUMS.txt", "RELEASE.md"):
        (output / name).write_bytes(files[name])
    print(f"Verified {apk} {apk_hash}, {kit} {kit_hash}, client {files['desk-version.json'].decode().strip()}")


if __name__ == "__main__":
    prepare(Path(sys.argv[1]), Path(sys.argv[2]), os.environ["SOURCE"], os.environ["VERSION"])
