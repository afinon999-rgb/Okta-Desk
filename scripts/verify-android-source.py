"""Match the executable and resources of a signed candidate to the current source."""
import argparse
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

PROJECT = Path(__file__).resolve().parents[1]
SIGNATURE_MEMBERS = {"META-INF/MANIFEST.MF", "META-INF/OKTA-DES.RSA", "META-INF/OKTA-DES.SF"}


def compare_contents(unsigned, signed):
    with ZipFile(unsigned) as expected, ZipFile(signed) as candidate:
        names = candidate.namelist()
        if len(names) != len(set(names)):
            raise ValueError("Duplicate entries in signed APK")
        if set(names) != set(expected.namelist()) | SIGNATURE_MEMBERS:
            raise ValueError("Signed APK contains missing or unexpected entries")
        for name in expected.namelist():
            if candidate.read(name) != expected.read(name):
                raise ValueError(f"Signed APK differs from rebuilt source in {name}")


def main(candidate, mobile=None):
    with tempfile.TemporaryDirectory(prefix="desk-rebuild-") as temp:
        unsigned = Path(temp) / "unsigned.apk"
        command = ["bash", PROJECT / "android/build-unsigned.sh", unsigned]
        if mobile:
            name, code = mobile
            command = [sys.executable, PROJECT / "android/mobile/build.py",
                       "--version-name", name, "--version-code", code, unsigned]
        build = subprocess.run(command,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if build.returncode:
            sys.stderr.buffer.write(build.stdout)
            raise SystemExit(build.returncode)
        compare_contents(unsigned, candidate)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mobile", nargs=2, metavar=("VERSION_NAME", "VERSION_CODE"))
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    main(args.candidate, args.mobile)
