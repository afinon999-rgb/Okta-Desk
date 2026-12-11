"""Exercise the distributed owner kit with the real gh CLI and a loopback API."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest
from urllib.parse import urlsplit
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
HEAD = "4fc3c1e6a8f8016b4456f222ba51e5b5ae791699"
PREVIOUS = "8ab5576fcc3f86a144a4192fd485ee93ba562c42"
PIN = "fe315aeb41d54d5f85c83d1208588b674bf7c0d9917abcdb25abfce89e38c5d9"
API = "/repos/Okta-Desk/Okta-Desk-Android-Signer"
FIELDS = ["OKTA_MOBILE_KEYSTORE_B64", "OKTA_MOBILE_KEYSTORE_PASSWORD"]
WINDOWS = os.name == "nt"


class Metadata(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_json(self, value, status=200):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urlsplit(self.path).path.removeprefix(API)
        d = self.server.state
        d["reads"].append(path)
        if path == "/user":
            value = {"id": d["owner"], "login": "fixture-owner"}
        elif path == "/user/memberships/orgs/Okta-Desk":
            value = {"state": "active", "role": d["role"]}
        elif path == "":
            value = {"owner": {"type": "Organization"}, "visibility": "public",
                     "default_branch": "main", "permissions": {"admin": True}}
        elif path == "/commits/main":
            value = {"sha": d["sha"]}
        elif path.startswith("/compare/"):
            value = {"status": "ahead", "total_commits": 1, "files": [
                item if isinstance(item, dict) else {"filename": item, "status": "modified"} for item in d["changed"]]}
        elif path == "/environments/android-signing":
            value = {"can_admins_bypass": False,
                     "deployment_branch_policy": {"custom_branch_policies": True},
                     "protection_rules": [{"type": "required_reviewers", "reviewers": [
                         {"type": "User", "reviewer": {"id": 360002955, "login": "fixture-owner"}}]}]}
        elif path.endswith("/deployment-branch-policies"):
            value = {"total_count": 1, "branch_policies": [{"type": "branch", "name": "main"}]}
        elif path == "/rulesets":
            value = [d["rule"]] if d.get("rule") else []
        elif path == "/rulesets/77":
            value = d["rule"]
        elif path == "/rules/branches/main":
            value = d["rule"]["rules"]
        elif path == "/branches/main":
            value = {"protected": bool(d.get("rule"))}
        elif path == "/contents/requesters.json":
            value = d["operators"]
        elif path.endswith("/variables"):
            value = {"variables": [{"name": "OKTA_MOBILE_CERT_SHA256", "value": d["pin"]}]}
        elif path.endswith("/secrets"):
            value = {"secrets": [{"name": n} for n in d.get("fields", FIELDS)]}
        elif path.endswith("/actions/workflows/sign-mobile.yml"):
            value = {"state": "active"}
        else:
            return self.send_json({"message": "unexpected test endpoint"}, 404)
        self.send_json(value)

    def do_POST(self):
        d = self.server.state
        if self.path != API + "/rulesets" or d.get("rule"):
            return self.send_json({"message": "unexpected fixture write"}, 409)
        if self.headers.get("Transfer-Encoding") == "chunked":
            data = bytearray()
            while (size := int(self.rfile.readline().strip(), 16)) != 0:
                data.extend(self.rfile.read(size))
                self.rfile.read(2)
        else:
            data = self.rfile.read(int(self.headers["Content-Length"]))
        d["rule"] = {**json.loads(data), "id": 77}
        d["writes"] += 1
        self.send_json(d["rule"], 201)


class Setup(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        cls.extracted = cls.root / "Распакованный комплект"
        with ZipFile(ROOT / "OktaDesk-Android-Setup.zip") as archive:
            entries = {"OwnerSignerSetup.java", "ConnectSigner.java", "04-Enable-Android.cmd", "README.md"}
            if set(archive.namelist()) != entries or len(archive.infolist()) != len(entries):
                raise AssertionError("Unexpected archive contents")
            for entry in entries:
                if archive.read(entry) != (ROOT / entry).read_bytes():
                    raise AssertionError("Archive differs from source: " + entry)
            archive.extractall(cls.extracted)
        cls.programs = cls.root / "Программы теста"
        tools = cls.programs / "GitHub CLI"
        tools.mkdir(parents=True)
        cls.real_gh = shutil.which("gh")
        if not cls.real_gh:
            raise RuntimeError("The installed GitHub CLI is required")
        cls.java = shutil.which("java")
        subprocess.run(["go", "build", "-o", str(tools / ("gh.exe" if WINDOWS else "gh")),
                        str(ROOT / "tests" / "ghrelay.go")], check=True)
        # Match the shipped CMD: JDK 21 on a Windows machine with an English ANSI
        # code page accepts these source names relative to the Unicode working directory.
        shutil.copyfile(ROOT / "tests" / "EnrollmentProbe.java", cls.root / "EnrollmentProbe.java")
        subprocess.run([cls.java, "-m", "jdk.compiler/com.sun.tools.javac.Main", "-encoding", "UTF-8",
                        "-d", "..", "ConnectSigner.java", "../EnrollmentProbe.java"],
                       cwd=cls.extracted, check=True)
        (cls.root / "gh-config").mkdir()
        (cls.root / "gh-config" / "hosts.yml").write_text(
            "github.com:\n  oauth_token: offline-placeholder\n  git_protocol: https\n  user: fixture\n",
            encoding="utf-8")
        cls.trace = cls.root / "relay.txt"
        cls.api = ThreadingHTTPServer(("127.0.0.1", 0), Metadata)
        loopback = "http://127.0.0.1:" + str(cls.api.server_port)
        overrides = {"ProgramFiles": str(cls.programs), "ProgramW6432": str(cls.programs),
                     "ProgramFiles(x86)": str(cls.programs), "DESK_FIXTURE_TRACE": str(cls.trace),
                     "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                     "DESK_FIXTURE_REAL_GH": cls.real_gh, "GH_CONFIG_DIR": str(cls.root / "gh-config"),
                     "NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost",
                     "HTTPS_PROXY": loopback, "HTTP_PROXY": loopback,
                     "https_proxy": loopback, "http_proxy": loopback, "DESK_FIXTURE_URL": loopback,
                     "GH_NO_UPDATE_NOTIFIER": "1", "GH_TELEMETRY": "0",
                     "GH_TOKEN": "fixture-must-be-removed", "GITHUB_TOKEN": "fixture-must-be-removed"}
        # Win32 compares environment names ignoring case. Do not send both
        # PROGRAMFILES and ProgramFiles and accidentally select the installed executable as the relay.
        cls.env = dict(os.environ)
        cls.env.update({key.upper() if WINDOWS else key: val for key, val in overrides.items()})
        threading.Thread(target=cls.api.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.api.server_close)
        cls.addClassCleanup(cls.api.shutdown)

    def setUp(self):
        self.state = {"writes": 0, "reads": [], "owner": 360002955, "role": "admin", "sha": HEAD,
                      "changed": [], "operators": {}, "pin": PIN}
        self.api.state = self.state
        self.trace.write_text("", encoding="utf-8")

    def execute(self, args):
        result = subprocess.run(args, cwd=self.extracted, env=self.env, input="\n", capture_output=True,
                                text=True, encoding="utf-8", errors="replace", timeout=90)
        if result.returncode:
            result.stderr += " Fixture reads: " + repr(self.state["reads"]) + ", relay: " + self.trace.read_text()
        return result

    def setup_kit(self):
        return self.execute(["cmd.exe", "/d", "/c", "04-Enable-Android.cmd"] if WINDOWS else
                            [self.java, "-Dfile.encoding=UTF-8", "OwnerSignerSetup.java"])

    def test_installed_gh_reads_only_the_loopback_fixture(self):
        env = {**self.env, "GH_TOKEN": "offline-placeholder"}
        result = subprocess.run([self.real_gh, "api", self.env["DESK_FIXTURE_URL"] + "/user/memberships/orgs/Okta-Desk",
                                 "--jq", '.state+":"+ .role'], env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, (result.stderr, self.state["reads"]))
        self.assertEqual(result.stdout.strip(), "active:admin")

    @unittest.skipUnless(WINDOWS, "original defect is specific to Win32 argv")
    def test_previous_helper_reproduces_reported_jq_error_before_writing(self):
        old = self.root / "old"
        old.mkdir()
        source = subprocess.check_output(["git", "show", PREVIOUS + ":owner/OwnerSignerSetup.java"], cwd=ROOT)
        (old / "OwnerSignerSetup.java").write_bytes(source)
        result = self.execute([self.java, "-Djdk.lang.Process.allowAmbiguousCommands=true",
                               "-Dfile.encoding=UTF-8", "../old/OwnerSignerSetup.java"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("failed to parse jq expression", result.stderr)
        self.assertIn(".state+:+.role", result.stderr)
        self.assertEqual(self.state["writes"], 0)

    def test_empty_registry_protects_main_once_without_accessing_signing_fields(self):
        for attempt in range(2):
            result = self.setup_kit()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("OKTA_SIGNER_MAIN_PROTECTED", result.stdout)
            self.assertIn("OKTA_SIGNER_WAITING_FOR_REQUESTER", result.stdout)
        self.assertEqual(self.state["writes"], 1)
        self.assertFalse(any(p.endswith(("/variables", "/secrets")) for p in self.state["reads"]))

    def test_registered_users_and_read_only_enrollment(self):
        self.state.update(sha="a"*40, changed=["requesters.json"], operators={"codex":12,"kimi":37})
        result = self.setup_kit()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("OKTA_MOBILE_SIGNING_FIELDS_PRESENT", result.stdout)
        check = self.execute([self.java, "-Dfile.encoding=UTF-8", "-cp", "..",
                              "EnrollmentProbe", self.state["sha"], PIN])
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertIn("OKTA_WINDOWS_ENROLLMENT_PREFLIGHT_OK", check.stdout)
        self.assertEqual(self.state["writes"], 1)

    def test_registration_with_an_added_request_can_connect_the_existing_key(self):
        self.state.update(sha="b"*40, changed=["requesters.json", {"filename":"requests/12.json", "status":"added"}],
                          operators={"codex":367616423})
        ready = self.setup_kit()
        self.assertEqual(ready.returncode, 0, ready.stderr)
        self.assertIn("OKTA_MOBILE_SIGNING_FIELDS_PRESENT", ready.stdout)
        self.state.update(pin="", fields=[])
        pending = self.setup_kit()
        self.assertIn("CONNECT", pending.stdout)
        self.assertNotIn("OKTA_MOBILE_SIGNING_FIELDS_PRESENT", pending.stdout)
        self.assertNotIn("OKTA_SIGNER_WAITING_FOR_REQUESTER", pending.stdout)
        self.assertEqual(self.state["writes"], 1)

    def test_modified_requests_and_disguised_paths_are_rejected(self):
        for name, status in (("requests/12.json","modified"), ("requests/../tools/sign.py","added"),
                             (".github/workflows/sign-mobile.yml","added")):
            with self.subTest(path=name, status=status):
                self.setUp()
                self.state.update(sha="b"*40, changed=[{"filename":name, "status":status}])
                self.assertNotEqual(self.setup_kit().returncode, 0)
                self.assertEqual(self.state["writes"], 0)

    def test_wrong_membership_or_unreviewed_workflow_holds_setup(self):
        for overrides in ({"owner":123}, {"role":"member"}, {"sha":"c"*40, "changed":[".github/workflows/sign-mobile.yml"]}):
            with self.subTest(overrides=overrides):
                self.setUp()
                self.state.update(overrides)
                self.assertNotEqual(self.setup_kit().returncode, 0)
                self.assertEqual(self.state["writes"], 0)

    def test_bypass_and_shared_owner_are_rejected(self):
        self.assertEqual(self.setup_kit().returncode, 0)
        self.state["operators"] = {"codex":360002955}
        self.assertNotEqual(self.setup_kit().returncode, 0)
        self.state["operators"] = {}
        self.state["rule"]["bypass_actors"] = [{"actor_type":"Integration","actor_id":12}]
        self.assertNotEqual(self.setup_kit().returncode, 0)
        self.assertEqual(self.state["writes"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
