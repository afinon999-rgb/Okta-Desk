import concurrent.futures
import http.client
import json
import os
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from codex_rpc import Codex, allowance, clean_env, role_config, validate
from store import Blocked, Stopped, Store
from team import Controller
from work import Checkout, run


class QueueTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.store = Store(self.directory / "state.sqlite")

    def add(self, goal="Контроль"):
        return self.store.command({"action": "task", "goal": goal})

    def test_concurrent_retries_and_single_lease(self):
        def create(_):
            self.store.command({"action": "task", "goal": "Одна задача"}, event_id="same")

        with concurrent.futures.ThreadPoolExecutor(5) as pool:
            list(pool.map(create, range(10)))
            self.assertEqual(len(self.store.snapshot()["tasks"]), 1)
            self.add("Вторая")
            jobs = list(pool.map(lambda _: self.store.claim(), range(6)))
        self.assertEqual(sum(bool(job) for job in jobs), 1)
        self.assertEqual(next(job for job in jobs if job).id, 1)

    def test_stop_all_revokes_approval_even_after_resume_and_restart(self):
        self.add()
        self.add()
        job = self.store.claim()
        job.approve("a", {"verdict": "approve"})
        job.require_approval("a")
        with self.assertRaises(Blocked):
            job.require_approval("b")
        self.store.command({"action": "stopall"})
        with self.assertRaises(ValueError):
            self.add()
        reopened = Store(self.store.path)
        self.assertTrue(reopened.snapshot()["paused"])
        reopened.command({"action": "resume"})
        self.assertIsNone(reopened.claim())
        reopened.command({"action": "resume", "id": job.id})
        second = reopened.claim()
        with self.assertRaises(Stopped):
            job.require_approval("a")
        with self.assertRaises(Stopped):
            job.set(status="done")
        with self.assertRaises(Blocked):
            second.require_approval("a")
        self.assertNotEqual(second.key, job.key)
        second.set(status="done")
        self.assertIsNone(reopened.claim())

    def test_paused_individual_and_global_are_distinct(self):
        self.add()
        self.add()
        first = self.store.claim()
        self.store.command({"action": "pause", "id": first.id})
        another = self.store.claim()
        self.store.command({"action": "pause"})
        self.assertIsNone(self.store.claim())
        self.store.command({"action": "resume"})
        self.assertEqual(self.store.claim().id, another.id)
        with self.assertRaises(Stopped):
            another.check()
        self.store.recover()
        self.assertEqual(
            {t["id"]: t["status"] for t in self.store.snapshot()["tasks"]}, {1: "paused", 2: "blocked"}
        )
        self.assertIsNone(self.store.claim())

    def test_release_ready_is_not_resubmitted_by_global_pause(self):
        self.add()
        job = self.store.claim()
        job.set(status="ready")
        self.store.command({"action": "pause"})
        self.store.command({"action": "resume"})
        self.assertIsNone(self.store.claim())

    def test_control_http(self):
        token = "local-" + "x" * 40
        with Controller(self.store, token, port=0) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()

            def call(payload=None, key="", secret=token, path="/control"):
                connection = http.client.HTTPConnection(*server.server_address, timeout=3)
                try:
                    headers = {"Authorization": "Bearer " + secret, "Content-Type": "application/json"}
                    if key:
                        headers["Idempotency-Key"] = key
                    connection.request(
                        "POST" if payload is not None else "GET",
                        path,
                        json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None,
                        headers,
                    )
                    response = connection.getresponse()
                    return response.status, json.loads(response.read())
                finally:
                    connection.close()

            try:
                self.assertEqual(call(secret="wrong")[0], 403)
                self.assertEqual(call(path="/control?task=1")[0], 404)
                self.assertEqual(call({"action": "task", "goal": " "})[0], 400)
                self.assertEqual(call({"action": "task", "goal": "я" * 4001})[0], 400)
                self.assertEqual(call({"action": "stop", "id": True})[0], 400)
                self.assertEqual(call({"action": "shell", "command": "echo"})[0], 400)
                for _ in range(2):
                    self.assertEqual(call({"action": "task", "goal": "Тест"}, "request_123456789")[0], 200)
                self.assertEqual(len(call()[1]["tasks"]), 1)
                job = self.store.claim()
                self.assertEqual(call({"action": "stopall"})[1]["tasks"][0]["status"], "stopped")
                with self.assertRaises(Stopped):
                    job.check()
            finally:
                server.shutdown()
                worker.join(3)

    def test_exact_git_tree_and_candidate_boundary(self):
        self.add()
        job = self.store.claim()
        checkout = Checkout(job, self.directory)
        path = checkout.path
        path.mkdir()
        checkout.git("init", "-b", "main")
        for log in ("agents.md", "project.md"):
            (path / log).write_text("baseline\n")
        checkout.git("add", "-A")
        checkout.git("commit", "-m", "fixture")
        checkout.base = checkout.git("rev-parse", "HEAD")
        (path / "src").mkdir()
        (path / "src/test.js").write_text("let x=2;\n")
        self.assertTrue(checkout.candidate()[1])
        for log in ("agents.md", "project.md"):
            (path / log).write_text("baseline\nentry\n")
        self.assertIn("src/test.js", checkout.candidate()[0])
        sha = checkout.seal()
        self.assertEqual(len(sha), 40)
        checkout.unchanged()
        (path / "src/test.js").write_text("let x=3;\n")
        with self.assertRaises(Blocked):
            checkout.unchanged()
        (path / "src/.env").write_text("test")
        with self.assertRaises(Blocked):
            checkout.candidate()

    def test_worker_stops_at_quota_or_unexpected_provider(self):
        self.add()
        job = self.store.claim()
        limits = {"ordinaryUsageAllowed": True, "rateLimits": {"primary": {"usedPercent": 80}}}
        client = Codex(job.check, self.directory)
        with (
            patch.object(client, "models", return_value={"gpt-6.3-astra": {"max"}}),
            patch.object(client, "call", return_value=limits) as rpc,
        ):
            with self.assertRaisesRegex(Blocked, "20%"):
                client.run(job, "plan", "goal", 2000)
            self.assertEqual(rpc.call_count, 1)
        self.assertEqual(self.store.snapshot()["limits"]["remaining_percent"], 20)
        limits["rateLimits"]["primary"]["usedPercent"] = 10
        with (
            patch.object(client, "models", return_value={"gpt-6.3-astra": {"max"}}),
            patch.object(client, "call", side_effect=[limits, {"model": "other"}]) as rpc,
        ):
            with self.assertRaisesRegex(Blocked, "модель"):
                client.run(job, "plan", "goal", 2000)
            self.assertEqual(rpc.call_count, 2)

    def test_turn_usage_and_cancel(self):
        self.add()
        job = self.store.claim()
        client = Codex(job.check, self.directory)
        client.thread, client.turn = "one", "stage"

        def meter(n):
            job.set(tokens=n)

        client.on_usage = meter
        for n in (25, 25, 11, 45):
            client.event(
                {
                    "method": "thread/tokenUsage/updated",
                    "params": {"threadId": "one", "tokenUsage": {"total": {"totalTokens": n}}},
                }
            )
        self.assertEqual(job.tokens, 45)
        with self.assertRaises(Blocked):
            client.event(
                {
                    "method": "account/rateLimits/updated",
                    "params": {"rateLimits": {"primary": {"usedPercent": 83}}},
                }
            )
        self.store.command({"action": "stopall"})
        with self.assertRaises(Stopped):
            client.receive()
        with patch.object(client, "send") as send:
            client.proc = subprocess.Popen(["cat"], stdout=subprocess.PIPE, stdin=subprocess.PIPE)
            client.close()
            self.assertEqual(send.call_args.args[0]["method"], "turn/interrupt")

    def test_model_profiles_and_fail_closed(self):
        self.assertEqual(role_config("qa")["model_reasoning_effort"], "low")
        self.assertEqual(role_config("lead")["model"], role_config("design")["model"])
        self.assertEqual(role_config("developer")["model"], "gpt-6.1-sol")
        with patch.dict(
            os.environ,
            {
                "OKTA_TEAM_GITHUB_TOKEN": "secret",
                "OPENAI_API_KEY": "secret",
                "OKTA_TELEGRAM_BOT_TOKEN": "secret",
                "OKTA_TEAM_TOKEN": "secret",
            },
        ):
            self.assertNotIn("secret", clean_env().values())
        for limits in (
            {},
            {"ordinaryUsageAllowed": True, "rateLimits": {}},
            {"ordinaryUsageAllowed": None, "rateLimits": {"primary": {"usedPercent": 0}}},
        ):
            with self.assertRaises(Blocked):
                allowance(limits)
        with self.assertRaises(Blocked):
            validate("review", '{"verdict":"pass","summary":"ok"}')
        with self.assertRaises(Blocked):
            validate("qa", '{"verdict":"pass","summary":"ok","canPublish":true}')

    def pipeline(
        self,
        *,
        ui=False,
        qa="pass",
        verdicts=("approve",),
        channel="web",
        publish=False,
        stop_on=None,
        test_result=True,
    ):
        self.add()
        self.job = self.store.claim()
        self.calls = []
        reviews = iter(verdicts)

        class Candidate:
            path = self.directory
            base = "b" * 40

            def start(inner):
                pass

            def candidate(inner):
                return ["src/client/file.jsx" if ui else "src/server/something.js"], ""

            def seal(inner):
                return "a" * 40

            def unchanged(inner):
                pass

            def checks(inner):
                self.calls.append("checks")
                return test_result, "test result"

            def schema_matches(inner):
                return True

            def publish_pr(inner):
                self.job.require_approval("a" * 40)
                self.calls.append("github")
                return 1

        def ask(job, path, stage, context, budget):
            self.calls.append(stage)
            if stage == stop_on:
                self.store.command({"action": "stopall"})
            if stage == "plan":
                return dict(verdict="plan", summary="criteria", ui=ui, channel=channel)
            if stage == "review":
                self.assertEqual(context["sha"], "a" * 40)
                return dict(verdict=next(reviews), summary="review")
            return dict(
                verdict={"design": "design", "develop": "implemented", "qa": qa}[stage], summary="feedback"
            )

        settings = {"OKTA_TEAM_GITHUB_TOKEN": "fixture" if publish else "", "OKTA_TEAM_AUTO_WEB": "1"}
        with (
            patch.dict(os.environ, settings),
            patch("web_release.release", return_value="https ok") as release,
        ):
            run(self.job, Candidate(), turn=ask)
            return release.call_count

    def test_corrective_round_repeats_test_and_review_only_after_fix(self):
        self.assertEqual(self.pipeline(verdicts=("fix", "approve")), 0)
        self.assertEqual(
            self.calls, ["plan", "develop", "checks", "qa", "review", "develop", "checks", "qa", "review"]
        )
        self.assertEqual(self.store.snapshot()["tasks"][0]["status"], "ready")

    def test_ui_includes_design_and_web_authorization(self):
        self.assertEqual(self.pipeline(ui=True, publish=True), 1)
        self.assertEqual(self.calls, ["plan", "design", "develop", "checks", "qa", "review", "github"])
        self.assertEqual(self.store.snapshot()["tasks"][0]["status"], "done")

    def test_android_never_auto_publishes(self):
        self.assertEqual(self.pipeline(ui=True, channel="both", publish=True), 0)
        self.assertIn("Android", self.store.snapshot()["tasks"][0]["summary"])

    def test_stopped_before_publication(self):
        with self.assertRaises(Stopped):
            self.pipeline(ui=True, publish=True, stop_on="review")
        self.assertNotIn("github", self.calls)

    def test_no_expensive_review_if_qa_fails(self):
        with self.assertRaisesRegex(Blocked, "Лимит"):
            self.pipeline(qa="fix", publish=True)
        self.assertNotIn("review", self.calls)
        self.assertEqual(self.calls.count("develop"), 4)

    def test_no_ai_qa_if_automated_checks_fail(self):
        with self.assertRaisesRegex(Blocked, "Лимит"):
            self.pipeline(test_result=False)
        self.assertNotIn("qa", self.calls)
        self.assertNotIn("review", self.calls)
        self.assertEqual(self.calls.count("checks"), 4)


if __name__ == "__main__":
    unittest.main()
