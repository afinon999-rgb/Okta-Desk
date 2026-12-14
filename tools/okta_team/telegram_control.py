"""Private-owner Telegram polling, using only the Python standard library."""

import json
import os
import re
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener


class TelegramError(Exception):
    def __init__(self, retry_after=5):
        super().__init__("Telegram request failed")
        self.retry_after = max(1, min(int(retry_after), 3600))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Telegram:
    def __init__(self, token):
        self._base = "https://api.telegram.org/bot" + token + "/"
        self._opener = build_opener(NoRedirect())

    def call(self, method, payload):
        request = Request(
            self._base + method,
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with self._opener.open(request, timeout=15) as response:
                raw = response.read(2_000_001)
            if len(raw) > 2_000_000:
                raise TelegramError()
            result = json.loads(raw)
        except HTTPError as error:
            retry = 5
            if error.code == 429:
                try:
                    retry = json.loads(error.read(65536)).get("parameters", {}).get("retry_after", 5)
                except (ValueError, TypeError, AttributeError):
                    pass
            raise TelegramError(retry) from None
        except (OSError, ValueError):
            raise TelegramError() from None
        if not isinstance(result, dict) or not result.get("ok"):
            raise TelegramError()
        return result.get("result")

    def updates(self, offset, timeout=5):
        result = self.call(
            "getUpdates", {"offset": offset, "timeout": timeout, "allowed_updates": ["message"], "limit": 100}
        )
        if not isinstance(result, list):
            raise TelegramError()
        return result

    def send(self, owner, text):
        self.call(
            "sendMessage",
            {"chat_id": owner, "text": text[:4000], "link_preview_options": {"is_disabled": True}},
        )


def parse_command(text):
    """Return a store command or a read-only command name."""
    text = text.strip()
    if re.fullmatch(r"стоп\s+вс[её][.!]?", text, re.IGNORECASE):
        return {"action": "stopall"}
    parts = text.split(maxsplit=1)
    if not parts:
        raise ValueError("Укажите команду.")
    name = parts[0].lower()
    argument = parts[1].strip() if len(parts) == 2 else ""
    if name in ("/queue", "/status", "/limits", "/report") and not argument:
        return name[1:]
    if name == "/task" and argument and len(argument) <= 4000:
        return {"action": "task", "goal": argument}
    if name in ("/pause", "/stop", "/stopall", "/resume"):
        command = {"action": name[1:]}
        if argument:
            if name == "/stopall" or not re.fullmatch(r"[1-9][0-9]{0,15}", argument):
                raise ValueError("Укажите положительный номер задачи.")
            command["id"] = int(argument)
        return command
    raise ValueError(
        "Команды: /task текст, /queue, /status, /limits, /report, /pause [id], /stop [id], /stopall, /resume [id]."
    )


def report(snapshot, kind="status"):
    limits = snapshot["limits"]
    if kind == "limits":
        remaining = limits.get("remaining_percent")
        return f"Резерв {limits['reserve_percent']}%. Остаток {'неизвестен' if remaining is None else str(remaining) + '%'}."
    tasks = snapshot["tasks"]
    if kind == "queue":
        tasks = [task for task in tasks if task["status"] not in ("done", "stopped")]
    statuses = {
        "running": "в работе",
        "ready": "готово к выпуску",
        "done": "завершено",
        "paused": "на паузе",
        "blocked": "требует внимания",
        "stopped": "остановлено",
        "queued": "в очереди",
    }
    lines = ["Очередь на паузе." if snapshot["paused"] else "Очередь открыта."]
    for task in tasks[:20]:
        status = statuses.get(task["status"], task["status"])
        line = f"№{task['id']} · {status} · {task.get('tokens', 0)} токенов\n{task['goal'][:180]}"
        if kind == "report":
            line += "\n" + task.get("summary", "")[:300]
            if task.get("pr_url"):
                line += "\n" + task["pr_url"]
        lines.append(line)
    if not tasks:
        lines.append("Задач нет.")
    return "\n\n".join(lines)[:4000]


def save_state(path, state):
    temporary = path.with_suffix(".tmp")
    with temporary.open("w", encoding="utf-8") as stream:
        os.chmod(temporary, 0o600)
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


def process_update(store, update, owner):
    message = update.get("message", {})
    sender, chat = message.get("from", {}), message.get("chat", {})
    if (
        type(sender.get("id")) is not int
        or sender["id"] != owner
        or type(chat.get("id")) is not int
        or chat["id"] != owner
        or chat.get("type") != "private"
        or not isinstance(message.get("text"), str)
    ):
        return None
    try:
        command = parse_command(message["text"])
        if isinstance(command, str):
            return report(store.snapshot(), command)
        snapshot = store.command(command, event_id=f"tg:{update['update_id']}")
        return report(snapshot)
    except ValueError:
        return "Проверьте команду. /task текст, /queue, /status, /limits, /report, /pause [id], /stop [id], /stopall, /resume [id]."


def poll(store, shutdown):
    """Run in a dedicated thread. No network activity occurs without both settings."""
    token = os.environ.get("OKTA_TELEGRAM_BOT_TOKEN", "")
    owner_text = os.environ.get("OKTA_TELEGRAM_OWNER_ID", "")
    if not token or not re.fullmatch(r"[1-9][0-9]{0,15}", owner_text):
        return
    owner = int(owner_text)
    telegram = Telegram(token)
    path = Path(store.path).parent / "telegram.offset"
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
        if (
            not isinstance(state, dict)
            or type(state.get("offset")) is not int
            or state["offset"] < 0
            or not isinstance(state.get("notified"), dict)
        ):
            raise ValueError()
    except (OSError, ValueError):
        state = None
    while not shutdown.is_set():
        try:
            if state is None:
                # Drop the entire pre-existing queue before accepting commands.
                backlog = telegram.updates(-1, timeout=0)
                offset = max((item["update_id"] + 1 for item in backlog), default=0)
                state = {
                    "offset": offset,
                    "notified": {str(task["id"]): task["status"] for task in store.snapshot()["tasks"]},
                }
                save_state(path, state)
            updates = telegram.updates(state["offset"])
            replies = []
            for update in updates:
                update_id = update.get("update_id")
                if type(update_id) is not int or update_id < state["offset"]:
                    continue
                reply = process_update(store, update, owner)
                # Store mutations use the update ID for replay-safe execution.
                state["offset"] = update_id + 1
                save_state(path, state)
                if reply:
                    replies.append(reply)
            # Execute every pending stop before making any outgoing delivery.
            if replies:
                telegram.send(owner, "\n\n".join(replies)[-4000:])
            notices = []
            changed = False
            for task in store.snapshot()["tasks"]:
                key, status = str(task["id"]), task["status"]
                previous = state["notified"].get(key)
                if previous == status:
                    continue
                state["notified"][key] = status
                changed = True
                if status in ("ready", "done", "blocked"):
                    text = f"#{task['id']} {status}\n{task['goal'][:180]}\n{task.get('summary', '')[:700]}"
                    if task.get("pr_url"):
                        text += "\n" + task["pr_url"]
                    notices.append(text)
            if changed:
                # Record before sending so a restart never repeats a delivery.
                save_state(path, state)
            if notices:
                telegram.send(owner, "\n\n".join(notices)[:4000])
        except TelegramError as error:
            shutdown.wait(error.retry_after)
        except (OSError, ValueError, KeyError, TypeError):
            # Never log exception strings containing transport URLs or task text.
            shutdown.wait(5)
