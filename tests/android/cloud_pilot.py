"""Rehearse both signing requests in an isolated software token, optionally on an empty Android emulator."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.request

import pexpect


ROOT = Path(__file__).resolve().parents[2]
ALIAS = "okta-desk-mobile"


def run(args, env):
    result = subprocess.run(args, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        raise RuntimeError(f"{Path(args[0]).name} failed: {result.stderr.decode(errors='replace')[-1600:]}")
    return result.stdout


def disposable_token(work, library, env):
    # SOFTHSM2_CONF selects only this new empty directory. Never initialize a real signing token.
    token_dir = work / "tokens"
    token_dir.mkdir(mode=0o700)
    soft_conf = work / "softhsm.conf"
    soft_conf.write_text(f"directories.tokendir = {token_dir}\nobjectstore.backend = file\nlog.level = ERROR\n")
    env["SOFTHSM2_CONF"] = str(soft_conf)
    utility = shutil.which("softhsm2-util")
    if utility is None or library.name != "libsofthsm2.so" or not library.is_file():
        raise ValueError("Install the Debian SoftHSM2 test module and add softhsm2-util to PATH")
    utility_args = [utility, "--module", str(library)]
    slots = run([*utility_args, "--show-slots"], env).decode()
    if "SoftHSM project" not in slots or re.findall(r"^\s*Initialized:\s*(yes|no)\s*$", slots, re.M) != ["no"]:
        raise RuntimeError("Expected the new empty SoftHSM2 test token")

    user_pin = secrets.token_hex(14)
    child = pexpect.spawn(utility, [*utility_args[1:], "--init-token", "--free", "--label", "Desk test only"],
                          env=env, echo=False, encoding="utf-8", timeout=30)
    try:
        for role, value in (("SO", secrets.token_hex(14)), ("user", user_pin)):
            for action in ("enter", "reenter"):
                child.expect_exact(f"Please {action} {role} PIN:")
                child.sendline(value)
        child.expect(pexpect.EOF)
    except pexpect.ExceptionPexpect:
        raise RuntimeError("Could not initialize the isolated test token") from None
    finally:
        child.close(force=True)
    if child.exitstatus != 0:
        raise RuntimeError("Test-token initialization failed")

    pin_file = work / "token.pin"
    pin_file.write_text(user_pin + "\n")
    provider = work / "token.cfg"
    provider.write_text(f"name=DeskCloudPilot\nlibrary={library.resolve()}\nslotListIndex=0\n"
                        "attributes(generate,CKO_PRIVATE_KEY,*) = {\n CKA_SENSITIVE=true\n CKA_EXTRACTABLE=false\n}\n")
    env.update(OKTA_MOBILE_PKCS11_CONFIG=str(provider), OKTA_MOBILE_PASSWORD_FILE=str(pin_file))
    tool = ["keytool", "-addprovider", "SunPKCS11", "-providerarg", provider, "-storetype", "PKCS11",
            "-keystore", "NONE", "-storepass:file", pin_file, "-alias", ALIAS]
    run([*tool, "-genkeypair", "-keyalg", "RSA", "-keysize", "3072", "-sigalg", "SHA256withRSA",
         "-validity", "14", "-dname", "CN=Isolated Test Only", "-noprompt"], env)
    return hashlib.sha256(run([*tool, "-exportcert"], env)).hexdigest()


def loopback_certificate(work, env):
    ca, server = work / "ca.pem", work / "localhost.pem"
    ca_key, server_key, csr = work / "ca.key", work / "localhost.key", work / "localhost.csr"
    run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=Desk Test CA",
         "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign",
         "-keyout", ca_key, "-out", ca], env)
    run(["openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
         "-keyout", server_key, "-out", csr], env)
    extensions = work / "localhost.ext"
    extensions.write_text("subjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\n"
                          "keyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n")
    run(["openssl", "x509", "-req", "-in", csr, "-CA", ca, "-CAkey", ca_key, "-CAcreateserial", "-days", "2",
         "-extfile", extensions, "-out", server], env)
    return ca, server, server_key


def sign_versions(work, env, ca, cert_pin):
    signed = []
    for code, version in ((12, "2.0.0"), (13, "2.0.1")):
        version_args = ["--version-name", version, "--version-code", str(code)]
        unsigned, output = work / f"{code}-unsigned.apk", work / f"{code}-signed.apk"
        run([sys.executable, "android/mobile/build.py", "--test-ca", ca, *version_args, unsigned], env)
        digest = hashlib.sha256(unsigned.read_bytes()).hexdigest()
        args = [sys.executable, "android/mobile/sign.py", "--pkcs11", "--approved-sha256", digest, "--cert-sha256",
                cert_pin, "--rehearsal", *version_args, unsigned, output]
        run(args, env)
        signed.append(output)
        for option in ("--cert-sha256", "--approved-sha256", "--rehearsal"):
            bad = args.copy()
            bad[-1] = work / "rejected.apk"
            if option == "--rehearsal":
                bad.remove(option)
            else:
                bad[bad.index(option) + 1] = "0" * 64
            result = subprocess.run(bad, cwd=ROOT, env=env, capture_output=True)
            if result.returncode == 0 or bad[-1].exists():
                raise RuntimeError(f"Signing incorrectly accepted {option} mismatch")
    return signed


def check_device(args, work, env, certs, signed):
    ca, server, server_key = certs
    receipts = work / "receipts.jsonl"
    fixture = subprocess.Popen([sys.executable, "tests/android/mobile_fixture.py", "--cert", server, "--key", server_key,
                                "--receipts", receipts], cwd=ROOT, env=env)
    try:
        context = ssl.create_default_context(cafile=str(ca))
        for _ in range(50):
            if fixture.poll() is not None:
                raise RuntimeError("Cannot start the private loopback fixture")
            try:
                with urllib.request.urlopen("https://localhost:8443/", context=context, timeout=1) as response:
                    if response.status == 200 and b"Android storage check" in response.read(512):
                        break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Private loopback fixture did not become ready")
        result = run([sys.executable, "tests/android/mobile_upgrade.py", "--adb", args.adb, "--port", str(args.port),
                      "--serial", args.serial, "--webview-timeout", str(args.webview_timeout),
                      "--official", ROOT / "android/artifacts/Okta-Desk-1.8.0.apk",
                      "--first", signed[0], "--next", signed[1], "--receipts", receipts], env)
        return json.loads(result)
    finally:
        fixture.terminate()
        fixture.wait(timeout=10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--softhsm-library", type=Path, default=Path("/usr/lib/softhsm/libsofthsm2.so"))
    parser.add_argument("--serial", help="Optional empty test emulator for an end-to-end upgrade")
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--port", type=int, default=5037)
    parser.add_argument("--webview-timeout", type=int, default=180)
    args = parser.parse_args()
    if args.serial and not re.fullmatch(r"emulator-\d+", args.serial):
        parser.error("Select an isolated Android emulator")
    os.umask(0o077)
    env = {key: value for key, value in os.environ.items() if not key.startswith("OKTA_MOBILE_")}
    with tempfile.TemporaryDirectory(prefix="desk-cloud-rehearsal-") as directory:
        work = Path(directory)
        cert_pin = disposable_token(work, args.softhsm_library, env)
        certs = loopback_certificate(work, env)
        signed = sign_versions(work, env, certs[0], cert_pin)
        result = {"softwareToken": "SoftHSM2", "sameCertificate": True, "separateSignerProcesses": 2,
                  "testOnlyVersions": [12, 13], "rejectedInvalidRequests": 6}
        if args.serial:
            result["device"] = check_device(args, work, env, certs, signed)
        print(json.dumps(result))


if __name__ == "__main__":
    main()
