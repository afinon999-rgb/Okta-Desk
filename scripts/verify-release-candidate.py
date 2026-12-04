"""Package a successful release:check build and inspect the bytes delivered to REG.RU."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inspect_bundle(output, apk, kit, sums):
    scanner = runpy.run_path(str(ROOT / "scripts/verify-android-release.py"))
    unpack = runpy.run_path(str(ROOT / "deploy/reg-ru/stage.py"))["unpack"]
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        transport = stage / "delivery.tar"
        with tarfile.open(transport, "w") as archive:
            for path in (apk, kit, sums):
                archive.add(path, arcname=path.name)
        app, kit_hash = unpack(transport, stage)
        files = sorted(p for p in app.rglob("*") if p.is_file())
        for path in files:
            if path.read_bytes() != (ROOT / path.relative_to(app)).read_bytes():
                raise ValueError(f"Packaged file differs from the tested source: {path.relative_to(app)}")
        for operator in ("okta-publisher.pyz", "okta-https.zip"):
            directory = stage / operator
            directory.mkdir()
            with zipfile.ZipFile(app / "dist/reg-ru" / operator) as archive:
                for member in archive.infolist():
                    if Path(member.filename).name != member.filename:
                        raise ValueError(f"Unexpected operator member: {member.filename}")
                    path = directory / member.filename
                    with path.open("xb") as file:
                        file.write(archive.read(member))
                    files.append(path)
        print(f"REG.RU SHA-256 {kit_hash}  {kit.name}", flush=True)
        print(f"REG.RU SHA-256 {digest(app / 'dist/server/index.js')}  dist/server/index.js", flush=True)
        scanner["scan"]([apk, kit, *files])
        shutil.copyfile(app / "dist/client/desk-version.json", output / "desk-version.json")
        return kit_hash, digest(app / "dist/reg-ru/okta-publisher.pyz")


def main(version, output):
    if not re.fullmatch(r"[1-9][0-9]{0,8}", version):
        raise ValueError("Invalid web version")
    output.mkdir(mode=0o700)
    release = json.loads((ROOT / "android/release.json").read_text())
    if not re.fullmatch(r"Okta-Desk-\d+\.\d+\.\d+\.apk", release["file"]):
        raise ValueError("Unexpected APK name")
    apk = output / release["file"]
    shutil.copyfile(ROOT / "android/artifacts" / apk.name, apk)
    apk_hash = digest(apk)
    quarantined = json.loads((ROOT / "android/quarantine.json").read_text())
    if apk_hash != release["sha256"] or apk_hash in quarantined:
        raise ValueError("APK fails the release integrity check")
    kit = output / f"Okta-Desk-REG-RU-web{version}.tar.gz"
    subprocess.run(["bash", "deploy/reg-ru/package.sh", str(kit)], cwd=ROOT, check=True)
    sums = output / "SHA256SUMS.txt"
    sums.write_text(f"{apk_hash}  {apk.name}\n{digest(kit)}  {kit.name}\n")
    kit_hash, operator_hash = inspect_bundle(output, apk, kit, sums)
    database, = [p for p in Path(os.environ["CLAMAV_DB_DIR"]).glob("daily.*") if p.suffix in (".cld", ".cvd")]
    info = subprocess.check_output(["sigtool", "--info", str(database)], text=True, env=dict(os.environ, LC_ALL="C"))
    lines = [line for line in info.splitlines() if line.startswith(("Version:", "Build time:"))]
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    run = f'{os.environ["GITHUB_SERVER_URL"]}/{os.environ["GITHUB_REPOSITORY"]}/actions/runs/{os.environ["GITHUB_RUN_ID"]}'
    (output / "RELEASE.md").write_text(
        f"# Okta-Desk web-v{version}\n\nИсходная ревизия `{commit}`. [Протокол проверки]({run}).\n\n"
        "Пройдены `npm run release:check`, испытания REG.RU, резервной копии и восстановления. "
        "ClamAV проверил APK, серверный архив, распакованные файлы и операторы. Обнаружено угроз: 0.\n\n"
        f"- База daily: {' / '.join(lines)}\n- SHA-256 APK: `{apk_hash}`\n"
        f"- SHA-256 пакета REG.RU: `{kit_hash}`\n- SHA-256 оператора публикации: `{operator_hash}`\n"
    )


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]).resolve())
