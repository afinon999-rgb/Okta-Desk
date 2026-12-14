import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from telegram_control import TelegramError, parse_command, poll, process_update


def update(number, text, owner=42, chat=42, kind="private"):
    return {
        "update_id": number,
        "message": {"from": {"id": owner}, "chat": {"id": chat, "type": kind}, "text": text},
    }


class Store:
    def __init__(self, path):
        self.path = path
        self.commands = []
        self.status = "running"

    def snapshot(self):
        return {
            "enabled": True,
            "paused": False,
            "tasks": [
                {
                    "id": 1,
                    "goal": "Проверка",
                    "status": self.status,
                    "stage": "test",
                    "summary": "Готово",
                    "round": 1,
                    "tokens": 0,
                    "pr_url": None,
                }
            ],
            "limits": {"reserve_percent": 10, "remaining_percent": None},
        }

    def command(self, payload, event_id):
        self.commands.append((payload, event_id))
        return self.snapshot()


class TelegramControlTests(unittest.TestCase):
    def test_commands(self):
        self.assertEqual(parse_command("Стоп всё!"), {"action": "stopall"})
        self.assertEqual(parse_command("стоп все"), {"action": "stopall"})
        self.assertEqual(parse_command("/task задача"), {"action": "task", "goal": "задача"})
        for name in ("pause", "resume", "stop"):
            self.assertEqual(parse_command("/" + name), {"action": name})
            self.assertEqual(parse_command("/" + name + " 4"), {"action": name, "id": 4})
        for name in ("queue", "status", "report", "limits"):
            self.assertEqual(parse_command("/" + name), name)
        for text in ("/stop 0", "/stop -1", "/resume 1.5", "/stopall 1", "/task", "/task " + "x" * 4001):
            with self.assertRaises(ValueError):
                parse_command(text)

    def test_owner_private_only(self):
        store = Store(Path("/unused"))
        for message in (
            update(1, "/stop", owner=43),
            update(2, "/stop", chat=-5, kind="group"),
            update(3, "/stop", owner="42"),
            update(4, "/stop", chat=43),
        ):
            self.assertIsNone(process_update(store, message, 42))
        self.assertEqual(store.commands, [])
        process_update(store, update(5, "стоп всё"), 42)
        self.assertEqual(store.commands, [({"action": "stopall"}, "tg:5")])

    def test_poll_skips_backlog_persists_offset_and_avoids_restart_reports(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / "team.sqlite")
            shutdown = threading.Event()
            calls, messages = [], []

            class FakeTelegram:
                def __init__(self, token):
                    self.count = 0

                def updates(self, offset, timeout=5):
                    calls.append(offset)
                    self.count += 1
                    if self.count == 1:
                        return [update(100, "/task OLD")]
                    if self.count == 2:
                        return [update(101, "/task NEW"), update(102, "стоп всё")]
                    store.status = "done"
                    shutdown.set()
                    return []

                def send(self, owner, text):
                    # All commands, including stopall, precede outgoing messages.
                    self_test.assertEqual(len(store.commands), 2)
                    self_test.assertEqual(owner, 42)
                    messages.append(text)

            self_test = self
            settings = {"OKTA_TELEGRAM_BOT_TOKEN": "fake-secret", "OKTA_TELEGRAM_OWNER_ID": "42"}
            with patch.dict(os.environ, settings), patch("telegram_control.Telegram", FakeTelegram):
                poll(store, shutdown)
            self.assertEqual(calls, [-1, 101, 103])
            self.assertEqual(
                store.commands,
                [({"action": "task", "goal": "NEW"}, "tg:101"), ({"action": "stopall"}, "tg:102")],
            )
            state = json.loads((Path(directory) / "telegram.offset").read_text())
            self.assertEqual(state, {"offset": 103, "notified": {"1": "done"}})
            self.assertNotIn("fake-secret", json.dumps(state))
            self.assertEqual(len(messages), 2)
            shutdown.clear()

            class RestartTelegram(FakeTelegram):
                def updates(self, offset, timeout=5):
                    self_test.assertEqual(offset, 103)
                    shutdown.set()
                    return []

            with patch.dict(os.environ, settings), patch("telegram_control.Telegram", RestartTelegram):
                poll(store, shutdown)
            self.assertEqual(len(messages), 2)

    def test_no_config_does_not_connect(self):
        with patch.dict(os.environ, {}, clear=True), patch("telegram_control.Telegram") as transport:
            poll(Store(Path("/unused")), threading.Event())
        transport.assert_not_called()

    def test_retry_uses_shutdown_event(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / "team.sqlite")
            shutdown = threading.Event()
            waits = []

            class FailedTelegram:
                def __init__(self, token):
                    pass

                def updates(self, *args, **kwargs):
                    raise TelegramError(30)

            def wait(seconds):
                waits.append(seconds)
                shutdown.set()

            with (
                patch.dict(os.environ, {"OKTA_TELEGRAM_BOT_TOKEN": "fake", "OKTA_TELEGRAM_OWNER_ID": "42"}),
                patch("telegram_control.Telegram", FailedTelegram),
                patch.object(shutdown, "wait", wait),
            ):
                poll(store, shutdown)
            self.assertEqual(waits, [30])


if __name__ == "__main__":
    unittest.main()
