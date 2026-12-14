import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import web_release as web
from store import Blocked, Stopped

A, B, C = "a" * 40, "b" * 40, "c" * 40


class Job:
    def __init__(self, path):
        self.store = SimpleNamespace(path=path)
        self.stopped = False
        self.approved = A

    def check(self):
        if self.stopped:
            raise Stopped()

    def require_approval(self, sha):
        self.check()
        if sha != self.approved:
            raise Blocked("No approval")


class WebReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.job = Job(self.directory / "state.sqlite")
        self.state = {"approved": A, "base": B, "pr": 1, "source": A}
        self.flow = web.Release(self.job, self.directory / "release.json", self.state)

    def test_bad_arguments_and_revoked_approval_never_call_github(self):
        with patch.object(web, "gh") as api:
            with self.assertRaises(Blocked):
                web.release(self.job, 1, "invalid", B)
            self.job.approved = B
            with self.assertRaises(Blocked):
                web.release(self.job, 1, A, B)
            api.assert_not_called()

    def test_main_code_drift_requires_new_acceptance(self):
        with patch.object(
            web,
            "gh",
            return_value={"status": "ahead", "files": [{"filename": "src/app.js", "status": "modified"}]},
        ):
            with self.assertRaisesRegex(Blocked, "Дерево приложения"):
                web.unchanged_tree(self.job, A, B)

    def test_only_automatic_journal_blocks_are_allowed(self):
        comparison = {
            "status": "ahead",
            "files": [{"filename": "agents.md", "status": "modified"}],
            "commits": [
                {
                    "author": {"login": "github-actions[bot]"},
                    "commit": {"message": "Обновить журналы Okta-Desk"},
                }
            ],
        }
        before = b"manual\n<!-- okta-git-log:start -->OLD<!-- okta-git-log:end -->"
        after = before.replace(b"OLD", b"NEW")
        with (
            patch.object(web, "gh", return_value=comparison),
            patch.object(web, "content", side_effect=[before, after]),
        ):
            web.unchanged_tree(self.job, A, B)
        with (
            patch.object(web, "gh", return_value=comparison),
            patch.object(web, "content", side_effect=[before, after.replace(b"manual", b"changed")]),
        ):
            with self.assertRaises(Blocked):
                web.unchanged_tree(self.job, A, B)

    def test_dispatch_requires_returned_id_and_never_retries_ambiguous_request(self):
        def api(job, endpoint, payload=None, method="GET", **kwargs):
            if endpoint.endswith("/git/ref/heads/main"):
                return {"object": {"sha": A}}
            self.assertTrue(payload["return_run_details"])
            self.assertEqual(method, "POST")
            return None

        with patch.object(web, "gh", side_effect=api) as mocked:
            with self.assertRaisesRegex(Blocked, "точный run ID"):
                self.flow.dispatch("candidate", "verify-candidate.yml", "main", A, {"version": "1"})
            count = mocked.call_count
            with self.assertRaisesRegex(Blocked, "неопределённый"):
                self.flow.dispatch("candidate", "verify-candidate.yml", "main", A, {"version": "1"})
            self.assertEqual(mocked.call_count, count)
        persisted = json.loads(self.flow.path.read_text())
        self.assertTrue(persisted["runs"]["candidate"]["intent"])

    def test_wait_rejects_wrong_commit_attempt_and_missing_platform(self):
        entry = {"id": 42, "sha": A, "workflow": "storage-platforms.yml"}
        run = {
            "id": 42,
            "head_sha": A,
            "path": ".github/workflows/storage-platforms.yml",
            "repository": {"id": web.REPO_ID},
            "head_repository": {"id": web.REPO_ID},
            "event": "workflow_dispatch",
            "head_branch": "main",
            "run_attempt": 1,
            "status": "completed",
            "conclusion": "success",
        }
        with patch.object(web, "gh", return_value={**run, "head_sha": B}):
            with self.assertRaisesRegex(Blocked, "другой ревизии"):
                self.flow.wait(entry)
        with (
            patch.object(web, "gh", return_value=run),
            patch.object(
                web, "pages", return_value=[{"name": "platforms (windows)", "conclusion": "success"}]
            ),
        ):
            with self.assertRaisesRegex(Blocked, "три платформы"):
                self.flow.wait(entry)
        with patch.object(web, "gh", return_value={**run, "run_attempt": 2}):
            with self.assertRaisesRegex(Blocked, "Попытка"):
                self.flow.wait(entry)

    def test_stop_cancels_only_owned_nonpublishing_pending_runs(self):
        self.state["runs"] = {
            "check": {"id": 1, "workflow": "verify-candidate.yml", "sha": A},
            "activate": {"id": 2, "publishing": True},
            "finished": {"id": 3, "complete": True},
            "unknown": {"intent": True},
        }
        self.job.stopped = True
        with patch.object(
            web,
            "gh",
            return_value={
                "status": "in_progress",
                "path": ".github/workflows/verify-candidate.yml",
                "head_sha": A,
            },
        ) as api:
            self.flow.cancel_checks()
            self.assertEqual(api.call_count, 2)
            self.assertTrue(api.call_args.args[1].endswith("/1/cancel"))

    def test_gh_guard_stops_before_process_creation(self):
        self.job.stopped = True
        with patch.object(web.subprocess, "Popen") as process:
            with self.assertRaises(Stopped):
                web.gh(self.job, web.ROOT + "/git/refs", {}, "POST")
            process.assert_not_called()

    def test_inherited_gh_token_is_not_accepted(self):
        with (
            patch.dict(web.os.environ, {"GH_TOKEN": "ambient-secret"}, clear=True),
            patch.object(web.subprocess, "Popen") as process,
        ):
            with self.assertRaisesRegex(Blocked, "OKTA_TEAM_GITHUB_TOKEN"):
                web.gh(self.job, web.ROOT + "/git/ref/heads/main")
            process.assert_not_called()

    def test_build_uses_new_journal_head_only_after_its_own_workflow(self):
        self.state["merged"] = B
        handoff = {
            "head_sha": B,
            "head_branch": "main",
            "repository": {"id": web.REPO_ID},
            "status": "completed",
            "conclusion": "success",
        }
        with (
            patch.object(web, "pages", side_effect=[[], [handoff]]),
            patch.object(web.time, "sleep"),
            patch.object(self.flow, "main", return_value=C),
            patch.object(web, "unchanged_tree") as verify,
        ):
            self.assertEqual(web.after_handoff(self.flow), C)
            verify.assert_called_once_with(self.job, B, C)

    def test_verified_chain_uses_exact_candidate_and_separate_transfer_activate_https(self):
        self.state.update(merged=A, version=1, tag_created=True, runs={"publish": {"id": 42}})
        archive = b"fake-verified-candidate"
        apk, kit = b"apk", b"kit"
        sums = (
            hashlib.sha256(apk).hexdigest()
            + "  Okta-Desk-2.0.0.apk\n"
            + hashlib.sha256(kit).hexdigest()
            + "  Okta-Desk-REG-RU-web1.tar.gz\n"
        ).encode()
        assets = [
            {"id": 1, "name": "Okta-Desk-2.0.0.apk"},
            {"id": 2, "name": "Okta-Desk-REG-RU-web1.tar.gz"},
            {"id": 3, "name": "SHA256SUMS.txt"},
        ]

        def api(job, endpoint, payload=None, method="GET", raw=False, **kwargs):
            if endpoint == web.ROOT:
                return {"id": web.REPO_ID}
            if endpoint.endswith("/pulls/1"):
                return {"head": {"sha": A}, "base": {"ref": "main", "repo": {"id": web.REPO_ID}}}
            if endpoint.endswith("/git/ref/heads/main"):
                return {"object": {"sha": A}}
            if endpoint.endswith("/git/ref/heads/release-candidates/web-v1") or endpoint.endswith(
                "/git/ref/tags/web-v1"
            ):
                return {"object": {"sha": C}}
            if endpoint.endswith("/git/commits/" + C):
                return {"parents": [{"sha": A}]}
            if "/compare/" in endpoint:
                return {
                    "files": [
                        {"filename": name, "status": "added"}
                        for name in (
                            "distribution/RELEASE.md",
                            "distribution/SHA256SUMS.txt",
                            "distribution/Okta-Desk-REG-RU-web1.tar.gz",
                        )
                    ]
                }
            if endpoint.endswith("/actions/artifacts/99/zip"):
                return archive
            if endpoint.endswith("/releases/tags/web-v1"):
                return {"draft": False, "prerelease": False, "tag_name": "web-v1", "assets": assets}
            if "/releases/assets/" in endpoint:
                return {1: apk, 2: kit, 3: sums}[int(endpoint.rsplit("/", 1)[1])]
            self.fail("Unexpected endpoint " + endpoint)

        def pages(job, endpoint, field=None):
            if "/pulls/1/files" in endpoint:
                return [{"filename": "src/client/app.jsx"}]
            if "/check-runs" in endpoint:
                return [{"status": "completed", "conclusion": "success"}]
            if "project-notes" in endpoint:
                return [
                    {
                        "head_sha": A,
                        "status": "completed",
                        "conclusion": "success",
                        "name": "Project handoff",
                        "pull_requests": [{"number": 1}],
                    }
                ]
            if "/artifacts" in endpoint:
                return [
                    {
                        "name": f"okta-desk-web1-{A}-2",
                        "id": 99,
                        "expired": False,
                        "size_in_bytes": 100,
                        "workflow_run": {"id": 501, "head_sha": A},
                        "digest": "sha256:" + hashlib.sha256(archive).hexdigest(),
                    }
                ]
            self.fail("Unexpected list " + endpoint)

        dispatches = []

        def dispatch(key, workflow, ref, sha, inputs, publishing=False):
            dispatches.append((key, inputs))
            return {"id": 501, "attempt": 2}

        with (
            patch.object(web, "gh", side_effect=api),
            patch.object(web, "pages", side_effect=pages),
            patch.object(web, "pin_policy"),
            patch.object(web, "unchanged_tree"),
            patch.object(
                web,
                "content",
                side_effect=lambda job, name, sha: (
                    sums if name.endswith("SHA256SUMS.txt") else (A + " /actions/runs/501").encode()
                ),
            ),
            patch.object(self.flow, "dispatch", side_effect=dispatch),
            patch.object(self.flow, "wait"),
        ):
            result = web.execute(self.flow)
            self.assertIn("web-v1", result)
            self.assertTrue(self.state["done"])
            self.assertEqual(
                dispatches[-3:],
                [
                    ("transfer", {"release": "web-v1", "publish": "false", "check_only": "false"}),
                    ("activate", {"release": "web-v1", "publish": "true", "check_only": "false"}),
                    ("https", {"check_https": "true"}),
                ],
            )
            count = len(dispatches)
            self.assertEqual(web.execute(self.flow), result)
            self.assertEqual(len(dispatches), count)

    def test_ci_waits_for_delayed_merge_sha_handoff_and_mergeability(self):
        pr = {
            "state": "open",
            "head": {"sha": A},
            "base": {"sha": B},
            "merge_commit_sha": C,
            "mergeable": None,
            "mergeable_state": "unknown",
        }
        refreshed = {**pr, "mergeable": True, "mergeable_state": "clean"}
        polling = [False]

        def api(job, endpoint):
            if "/git/commits/" in endpoint:
                return {"parents": [{"sha": A}, {"sha": B}]}
            polling[0] = True
            return refreshed

        def pages(job, endpoint, field=None):
            if not polling[0] or C not in endpoint:
                return []
            if field == "check_runs":
                return [{"status": "completed", "conclusion": "success"}]
            return [
                {
                    "head_sha": C,
                    "event": "pull_request",
                    "path": ".github/workflows/project-notes.yml",
                    "repository": {"id": web.REPO_ID},
                    "status": "completed",
                    "conclusion": "success",
                    "name": "Project handoff",
                    "pull_requests": [{"number": 1}],
                }
            ]

        with (
            patch.object(web, "gh", side_effect=api),
            patch.object(web, "pages", side_effect=pages),
            patch.object(web.time, "sleep"),
        ):
            self.assertEqual(web.wait_for_ci(self.flow, pr), refreshed)
        self.assertTrue(polling[0])

    def test_dispatch_inputs_match_installed_workflows(self):
        import re

        expected = {
            "verify-candidate.yml": {"version"},
            "prepare-release-files.yml": {"version", "run_id", "attempt", "head_sha"},
            "storage-platforms.yml": {"run_id", "platform"},
            "ios-keyboard.yml": {"runner", "device"},
            "reg-ru-stage.yml": {"release", "publish", "check_only"},
            "reg-ru-public.yml": {"check_https"},
        }
        for name, keys in expected.items():
            workflow = (web.SOURCE / ".github/workflows" / name).read_text()
            header = workflow.split("permissions:", 1)[0]
            self.assertIn("workflow_dispatch:", header)
            self.assertEqual(set(re.findall(r"^      ([a-z_]+):", header, re.M)), keys)
        self.assertIn("on: pull_request", (web.SOURCE / ".github/workflows/project-notes.yml").read_text())

    def test_release_checkpoint_prevents_repeated_execution(self):
        def execute(flow):
            if flow.state.get("done"):
                return flow.state["result"]
            flow.state.update(done=True, result="web-v1 verified")
            flow.save()
            return flow.state["result"]

        with patch.object(web, "execute", side_effect=execute):
            self.assertEqual(web.release(self.job, 1, A, B), "web-v1 verified")
            self.assertEqual(web.release(self.job, 1, A, B), "web-v1 verified")
        self.job.approved = C
        with self.assertRaisesRegex(Blocked, "другой приёмкой"):
            web.release(self.job, 1, C, B)


if __name__ == "__main__":
    unittest.main()
