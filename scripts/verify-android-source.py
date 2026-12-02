"""Match the executable and resources of a signed candidate to the current source."""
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


def main(candidate):
    with tempfile.TemporaryDirectory(prefix="desk-rebuild-") as temp:
        unsigned = Path(temp) / "unsigned.apk"
        build = subprocess.run(["bash", PROJECT / "android/build-unsigned.sh", unsigned],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if build.returncode:
            sys.stderr.buffer.write(build.stdout)
            raise SystemExit(build.returncode)
        compare_contents(unsigned, candidate)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: verify-android-source.py signed-candidate.apk")
    main(Path(sys.argv[1]))
