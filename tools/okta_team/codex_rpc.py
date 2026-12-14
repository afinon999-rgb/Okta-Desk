"""Codex app-server stdio client. One cancellable, metered turn per stage."""

import json
import os
import queue
import signal
import subprocess
import threading
import time
import tomllib
from pathlib import Path

from store import Blocked

ROOT = Path(__file__).resolve().parents[2]
ROLES = {"plan": "lead", "review": "lead", "qa": "qa", "design": "design", "develop": "developer"}
ROLE_SPECS = {
    "lead": ("gpt-6.3-astra", "max"),
    "developer": ("gpt-6.1-sol", "medium"),
    "design": ("gpt-6.3-astra", "max"),
    "qa": ("gpt-6.1-sol", "low"),
}
VERDICTS = {
    "plan": ["plan", "blocked"],
    "develop": ["implemented", "blocked"],
    "qa": ["pass", "fix", "blocked"],
    "design": ["design", "blocked"],
    "review": ["approve", "fix", "blocked"],
}


def role_config(role):
    path = ROOT / ".codex" / "agents" / ("okta_" + role + ".toml")
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    if (data["model"], data["model_reasoning_effort"]) != ROLE_SPECS[role]:
        raise Blocked("Профиль модели не соответствует настройкам команды.")
    return data


def schema(stage):
    fields = {"verdict": {"type": "string", "enum": VERDICTS[stage]}, "summary": {"type": "string"}}
    if stage == "plan":
        fields.update(
            ui={"type": "boolean"}, channel={"type": "string", "enum": ["web", "android", "both", "manual"]}
        )
    return {"type": "object", "properties": fields, "additionalProperties": False, "required": list(fields)}


def validate(stage, output):
    try:
        answer = json.loads(output)
        fields = schema(stage)["properties"]
        if not isinstance(answer, dict) or set(answer) != set(fields):
            raise ValueError()
        for k, spec in fields.items():
            kind = bool if spec["type"] == "boolean" else str
            if type(answer[k]) is not kind or ("enum" in spec and answer[k] not in spec["enum"]):
                raise ValueError()
        if not answer["summary"].strip() or len(answer["summary"]) > 6000:
            raise ValueError()
        return answer
    except (TypeError, ValueError):
        raise Blocked("Ответ роли не прошёл проверку формата. Выпуск закрыт.") from None


def allowance(limits):
    # Explicit account permission is required in addition to the usage windows.
    if limits.get("ordinaryUsageAllowed") is not True:
        raise Blocked("Включённый расход Codex не подтверждён. Проверьте подписку и лимиты.")
    quota = limits.get("rateLimits") or {}
    if quota.get("spendControlReached") or quota.get("rateLimitReachedType"):
        raise Blocked("Достигнут лимит Codex.")
    windows = [quota.get(key) for key in ("primary", "secondary")]
    used = [w["usedPercent"] for w in windows if w and isinstance(w.get("usedPercent"), (int, float))]
    if not used or not all(0 <= n <= 100 for n in used):
        raise Blocked("Codex не подтвердил остаток лимита. Задача приостановлена.")
    return 100 - max(used)


def clean_env():
    # Keep the Telegram and GitHub identities out of model and test processes.
    return {
        k: os.environ[k]
        for k in (
            "PATH",
            "LANG",
            "HOME",
            "USER",
            "TMPDIR",
            "LC_ALL",
            "SSL_CERT_FILE",
            "CODEX_SQLITE_HOME",
            "XDG_CONFIG_HOME",
            "XDG_RUNTIME_DIR",
        )
        if k in os.environ
    }


class Codex:
    def __init__(self, check, cwd, timeout=1200):
        self.check, self.cwd = check, Path(cwd)
        self.deadline = time.monotonic() + timeout
        self.events = queue.Queue()
        self.pending = {}
        self.counter = 0
        self.thread = self.turn = None
        self.text = ""
        self.usage = 0
        self.on_usage = lambda _: None

    def __enter__(self):
        args = ["codex", "app-server", "--listen", "stdio://"]
        for setting in (
            "agents.enabled=false",
            "features.apps=false",
            "features.plugins=false",
            'mcp_servers.oodesk={url="https://desk.oktabrew.ru/mcp",enabled=false}',
            'shell_environment_policy.inherit="none"',
            'web_search="disabled"',
            'shell_environment_policy.set={PATH="/usr/local/bin:/usr/bin:/bin",GIT_OPTIONAL_LOCKS="0"}',
            'permissions.okta-read={filesystem={":minimal"="read",":workspace_roots"="read"},network={enabled=false}}',
            'permissions.okta-edit={filesystem={":minimal"="read",":workspace_roots"={'
            '"."="write",".git"="read",".codex"="read",".agents"="read",".github"="read",'
            '"tools"="read","deploy"="read","scripts"="read"}},network={enabled=false}}',
            'default_permissions="okta-read"',
        ):
            args.extend(["-c", setting])
        self.proc = subprocess.Popen(
            args,
            cwd=self.cwd,
            env=clean_env(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        threading.Thread(target=self._read, daemon=True).start()
        try:
            self.call(
                "initialize",
                {
                    "clientInfo": {"name": "okta_team", "version": "1.0.0", "title": "Okta-Desk"},
                    "capabilities": {"experimentalApi": True},
                },
            )
            self.send({"method": "initialized", "params": {}})
            account = self.call("account/read", {"refreshToken": False}).get("account") or {}
            if account.get("type") != "chatgpt":
                raise Blocked("Войдите в Codex через ChatGPT под отдельным пользователем службы.")
            return self
        except BaseException:
            self.close()
            raise

    def _read(self):
        try:
            for line in self.proc.stdout:
                self.events.put(json.loads(line))
        except (ValueError, OSError):
            pass
        finally:
            self.events.put(None)

    def send(self, message):
        try:
            self.proc.stdin.write(json.dumps(message, ensure_ascii=False).encode() + b"\n")
            self.proc.stdin.flush()
        except (OSError, ValueError):
            raise Blocked("Codex App Server недоступен. Проверьте службу и авторизацию.") from None

    def receive(self):
        while True:
            self.check()
            if time.monotonic() >= self.deadline:
                raise Blocked("Истекло время выполнения этапа.")
            try:
                event = self.events.get(timeout=0.35)
                if event is None:
                    raise Blocked("Codex App Server завершился во время работы.")
                return event
            except queue.Empty:
                continue

    def call(self, method, params):
        self.counter += 1
        self.send({"id": self.counter, "method": method, "params": params})
        while True:
            event = self.receive()
            if "method" not in event and event.get("id") == self.counter:
                if "error" in event:
                    raise Blocked("Codex отклонил запрос " + method + ". Проверьте доступ и версию CLI.")
                return event["result"]
            self.event(event)

    def event(self, event):
        method = event.get("method")
        if "id" in event and method:
            self.send(
                {"id": event["id"], "error": {"code": -32601, "message": "Interactive action unavailable"}}
            )
            raise Blocked("Codex запросил дополнительное разрешение.")
        data = event.get("params", {})
        if method == "account/rateLimits/updated":
            limit = data.get("rateLimits") or {}
            if limit.get("rateLimitReachedType") or limit.get("spendControlReached"):
                raise Blocked("Codex сообщил об исчерпании лимита.")
            for key in ("primary", "secondary"):
                window = limit.get(key) or {}
                if window.get("usedPercent", 0) >= 100 - getattr(self, "reserve", 20):
                    raise Blocked("Достигнут резерв лимита Codex.")
        if not self.thread or data.get("threadId") != self.thread:
            return
        if method == "thread/tokenUsage/updated":
            n = data["tokenUsage"]["total"]["totalTokens"]
            if type(n) is int and n > self.usage:
                self.usage = n
                self.on_usage(n)
        if method == "item/completed" and data["item"].get("type") == "agentMessage":
            self.text = data["item"]["text"]
        if method == "turn/completed":
            self.pending[data["turn"]["id"]] = data["turn"]

    def models(self):
        result = {}
        cursor = None
        while True:
            chunk = self.call("model/list", {"cursor": cursor, "limit": 100})
            for entry in chunk["data"]:
                result[entry["model"]] = {e["reasoningEffort"] for e in entry["supportedReasoningEfforts"]}
            cursor = chunk.get("nextCursor")
            if not cursor:
                return result

    def run(self, job, stage, prompt, budget):
        config = role_config(ROLES[stage])
        model, effort = config["model"], config["model_reasoning_effort"]
        if effort not in self.models().get(model, set()):
            raise Blocked(f"Подключение Codex не предоставляет {model} в режиме {effort}.")
        self.reserve = job.store.reserve
        left = allowance(self.call("account/rateLimits/read", {}))
        job.remaining(left)
        if left <= self.reserve:
            raise Blocked(f"Зарезервировано {self.reserve}% лимита Codex. Запуск приостановлен.")
        start = job.tokens

        def meter(n):
            job.set(tokens=start + n)
            if job.tokens >= budget:
                raise Blocked("Достигнут бюджет задачи. Следующий вызов отключён.")

        self.on_usage = meter
        access = "okta-edit" if stage == "develop" else "okta-read"
        context = self.call(
            "thread/start",
            {
                "cwd": str(self.cwd),
                "model": model,
                "permissions": access,
                "ephemeral": True,
                "approvalPolicy": "never",
                "developerInstructions": config["developer_instructions"],
                "config": {"model_reasoning_effort": effort, "agents.enabled": False},
            },
        )
        if (
            context["model"] != model
            or context.get("modelProvider") != "openai"
            or context.get("reasoningEffort") != effort
            or (context.get("activePermissionProfile") or {}).get("id") != access
        ):
            raise Blocked("Codex не подтвердил нужную модель, режим или права этой роли.")
        self.thread = context["thread"]["id"]
        self.check()
        response = self.call(
            "turn/start",
            {
                "threadId": self.thread,
                "effort": effort,
                "model": model,
                "input": [{"type": "text", "text": prompt}],
                "outputSchema": schema(stage),
            },
        )
        self.turn = response["turn"]["id"]
        while self.turn not in self.pending:
            self.event(self.receive())
        result = self.pending.pop(self.turn)
        self.turn = None
        if result["status"] != "completed" or not self.usage:
            raise Blocked("Этап прерван или Codex не передал данные о расходе.")
        return validate(stage, self.text)

    def close(self):
        if self.turn and self.proc.poll() is None:
            try:
                self.send(
                    {
                        "method": "turn/interrupt",
                        "id": self.counter + 1,
                        "params": {"threadId": self.thread, "turnId": self.turn},
                    }
                )
            except Blocked:
                pass
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                self.proc.wait(timeout=1.5)
                break
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(self.proc.pid, sig)
                except ProcessLookupError:
                    break
        self.proc.wait()
        self.proc.stdout.close()

    def __exit__(self, *exc):
        self.close()
