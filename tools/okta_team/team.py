"""Okta-Desk single-worker control service. Python 3.11+ on Linux."""

import argparse
import fcntl
import hmac
import json
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from codex_rpc import ROLE_SPECS, Codex, allowance, role_config
from store import Blocked, Stopped, Store
from telegram_control import parse_command, poll, report
from work import MAX_TOKENS, Checkout, run


class Control(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # Even the path of a malformed request may contain confidential data.
        pass

    def reply(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def handle_command(self):
        if self.path != "/control":
            return self.reply(404, {})
        supplied = self.headers.get("Authorization", "").encode()
        if not hmac.compare_digest(supplied, self.server.authorization):
            return self.reply(403, {})
        store = self.server.store
        try:
            if self.command == "GET":
                return self.reply(200, store.snapshot())
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 24000 or self.headers.get("Transfer-Encoding"):
                return self.reply(413, {})
            if self.headers.get_content_type() != "application/json":
                return self.reply(415, {})
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError()
            creating = data.get("action") == "task"
            if set(data) - ({"action", "goal"} if creating else {"action", "id"}):
                raise ValueError()
            key = self.headers.get("Idempotency-Key")
            if key and not re.fullmatch(r"[a-zA-Z0-9_-]{16,80}", key):
                raise ValueError()
            snapshot = store.command(data, "web:" + key if creating and key else None)
        except (ValueError, RecursionError, UnicodeError):
            return self.reply(400, {})
        except sqlite3.Error:
            return self.reply(503, {})
        self.reply(200, snapshot)

    do_GET = handle_command
    do_POST = handle_command


class Controller(ThreadingHTTPServer):
    def __init__(self, store, token, port=8765):
        if not re.fullmatch(r"[a-zA-Z0-9_-]{32,128}", token):
            raise Blocked("Для локального соединения нужен OKTA_TEAM_TOKEN.")
        self.store = store
        self.authorization = ("Bearer " + token).encode()
        super().__init__(("127.0.0.1", port), Control)

    def get_request(self):
        client, address = super().get_request()
        client.settimeout(8)
        return client, address

    def handle_error(self, request, client_address):
        # The worker must stay available when a browser aborts a pending refresh.
        pass


def execute(job, budget):
    directory = job.store.path.parent / "runs" / f"{job.id}-{job.key}"
    try:
        job.check()
        if not shutil.which("podman") or not shutil.which("codex"):
            raise Blocked("Для выполнения нужны Codex CLI и изолированный стенд Podman.")
        if os.environ.get("OKTA_TEAM_GITHUB_TOKEN") and not shutil.which("gh"):
            raise Blocked("Установите GitHub CLI для работы с репозиторием.")
        directory.mkdir(mode=0o700, parents=True)
        run(job, Checkout(job, directory), budget=budget)
    except Stopped:
        return
    except Blocked as error:
        reason = str(error)
    except Exception as error:
        # Never pass subprocess output, request URLs or environment values to the owner.
        reason = f"Этап {job.stage} прерван ({type(error).__name__}). Проверьте конфигурацию службы."
    else:
        return
    finally:
        # Retain only accepted local work without a remote copy.
        with job.store.db() as db:
            row = db.execute("SELECT status,pr_url,run FROM tasks WHERE id=?", (job.id,)).fetchone()
        if not (row["status"] == "ready" and not row["pr_url"] and row["run"] == job.key):
            shutil.rmtree(directory, ignore_errors=True)
    job.set(status="blocked", summary=reason[:900], decision=None)


def serve(store):
    shutdown = threading.Event()
    budget = int(os.environ.get("OKTA_TEAM_MAX_TOKENS", MAX_TOKENS))
    if not 0 < budget <= MAX_TOKENS:
        raise Blocked("Проверьте бюджет одной задачи.")
    with (store.path.parent / "service.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked("Эта очередь уже обслуживается другим процессом.") from None
        with Controller(store, os.environ.get("OKTA_TEAM_TOKEN", "")) as server:
            store.recover()
            for signum in (signal.SIGINT, signal.SIGTERM):
                signal.signal(signum, lambda *_: shutdown.set())
            threading.Thread(target=server.serve_forever, daemon=True).start()
            threading.Thread(target=poll, args=(store, shutdown), daemon=True).start()
            try:
                while not shutdown.is_set():
                    job = store.claim()
                    if not job:
                        shutdown.wait(1)
                        continue
                    job.shutdown = shutdown
                    try:
                        execute(job, budget)
                    except Stopped:
                        # An owner command may have revoked the run while a failure was recorded.
                        pass
            finally:
                server.shutdown()
                store.recover()


def doctor(store):
    missing = [binary for binary in ("git", "codex", "gh", "podman") if not shutil.which(binary)]
    if missing:
        raise Blocked("Не найдены " + ", ".join(missing))
    image = os.environ.get("OKTA_TEAM_TEST_IMAGE", "localhost/okta-team-checks:1")
    if subprocess.run(["podman", "image", "exists", image], capture_output=True, timeout=30).returncode:
        raise Blocked("Проверьте образ изолированного стенда и доступ Podman.")
    for role in ROLE_SPECS:
        role_config(role)
    with Codex(lambda: None, Path(__file__).parent, timeout=40) as client:
        profiles = client.call("permissionProfile/list", {})["data"]
        allowed = {profile["id"] for profile in profiles if profile["allowed"]}
        if not {"okta-read", "okta-edit"} <= allowed:
            raise Blocked("Codex не подтвердил изоляцию ролей.")
        models = client.models()
        for model, effort in ROLE_SPECS.values():
            if effort not in models.get(model, set()):
                raise Blocked(f"Недоступен {model} {effort}.")
        left = allowance(client.call("account/rateLimits/read", {}))
        store.remaining(left)
        if left <= store.reserve:
            raise Blocked("Остаток достиг резерва.")
    return {
        "codex": True,
        "remaining_percent": left,
        "reserve_percent": store.reserve,
        "github_configured": bool(os.environ.get("OKTA_TEAM_GITHUB_TOKEN")),
        "telegram_configured": bool(
            os.environ.get("OKTA_TELEGRAM_BOT_TOKEN") and os.environ.get("OKTA_TELEGRAM_OWNER_ID")
        ),
    }


def menu(store):
    print("Команда Okta-Desk. Введите цель одной строкой или выберите команду.")
    print("Статус · Пауза · Стоп всё · Продолжить · Выход")
    print("Для одной задачи используйте /stop 1 или /resume 1. Выход закрывает только меню.")
    commands = {
        "статус": "/report",
        "пауза": "/pause",
        "продолжить": "/resume",
        "стоп": "/stop",
        "стоп все": "/stopall",
        "стоп всё": "/stopall",
    }
    print(report(store.snapshot(), "report"))
    while True:
        try:
            line = input("Okta-Desk > ").strip()
            if not line:
                continue
            if line.lower() in ("выход", "/exit"):
                return
            entry = commands.get(line.lower().rstrip(".!"), line)
            if not entry.startswith("/"):
                entry = "/task " + entry
            parsed = parse_command(entry)
            if isinstance(parsed, str):
                print(report(store.snapshot(), parsed))
            else:
                print(report(store.command(parsed), "report"))
        except ValueError as error:
            print(error)
        except (KeyboardInterrupt, EOFError):
            return


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("serve", "doctor", "menu", "status", "queue", "limits", "report", "stopall"):
        commands.add_parser(name)
    for name in ("resume", "pause", "stop"):
        commands.add_parser(name).add_argument("id", type=int, nargs="?")
    commands.add_parser("task").add_argument("goal")
    args = vars(parser.parse_args())
    directory = Path(os.environ.get("OKTA_TEAM_STATE", Path.home() / ".local/state/okta-team")).resolve()
    store = Store(directory / "team.sqlite")
    action = args["action"]
    if action == "serve":
        return serve(store)
    if action == "menu":
        return menu(store)
    if action == "doctor":
        result = doctor(store)
    elif action in ("status", "queue", "report", "limits"):
        result = store.snapshot()
        if action == "limits":
            result = result["limits"]
        elif action == "queue":
            result = [t for t in result["tasks"] if t["status"] in ("running", "queued", "paused")]
    else:
        result = store.command(args)
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (Blocked, ValueError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
