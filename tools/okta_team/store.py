"""Single-worker task queue. The cancellation token survives a fast pause/resume."""

import json
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path


class Stopped(Exception):
    """The owner paused or revoked this run."""


class Blocked(Exception):
    """A prerequisite was not satisfied. Only safe messages belong here."""


class Store:
    def __init__(self, path, reserve=20):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        self.reserve = reserve
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS control(
                    id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER DEFAULT 0,
                    remaining REAL, checked INTEGER
                );
                INSERT OR IGNORE INTO control(id) VALUES(1);
                CREATE TABLE IF NOT EXISTS tasks(
                    id INTEGER PRIMARY KEY, goal TEXT NOT NULL, status TEXT DEFAULT 'queued',
                    stage TEXT DEFAULT 'queued', summary TEXT DEFAULT '', round INTEGER DEFAULT 0,
                    tokens INTEGER DEFAULT 0, pr_url TEXT, run TEXT, sha TEXT, branch TEXT,
                    decision TEXT, held INTEGER DEFAULT 0, submitting INTEGER DEFAULT 0,
                    created INTEGER DEFAULT (unixepoch())
                );
                CREATE UNIQUE INDEX IF NOT EXISTS single_worker ON tasks(status) WHERE status='running';
                CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY);
                CREATE TABLE IF NOT EXISTS history(
                    id INTEGER PRIMARY KEY, task INTEGER, at INTEGER DEFAULT (unixepoch()),
                    stage TEXT, status TEXT, tokens INTEGER, sha TEXT
                );
            """)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("BEGIN IMMEDIATE")
                yield db
        finally:
            db.close()

    def snapshot(self):
        with self.db() as db:
            c = db.execute("SELECT * FROM control").fetchone()
            rows = db.execute("""SELECT id,goal,status,stage,summary,round,tokens,pr_url
                FROM tasks ORDER BY status='running' DESC, id DESC LIMIT 50""")
            remaining = c["remaining"] if (c["checked"] or 0) > time.time() - 600 else None
            return dict(
                enabled=True,
                paused=bool(c["paused"]),
                tasks=[dict(r) for r in rows],
                limits=dict(reserve_percent=self.reserve, remaining_percent=remaining),
            )

    def command(self, payload, event_id=None):
        if not isinstance(payload, dict):
            raise ValueError("Ожидается команда")
        action, number = payload.get("action"), payload.get("id")
        if number is not None and (type(number) is not int or number < 1 or number > 2**53 - 1):
            raise ValueError("Неверный номер задачи")
        if action not in ("task", "pause", "resume", "stop", "stopall"):
            raise ValueError("Неизвестная команда")
        if action == "task":
            goal = payload.get("goal")
            if not isinstance(goal, str) or not goal.strip() or len(goal) > 4000:
                raise ValueError("Нужна цель длиной до 4000 символов")
        with self.db() as db:
            if event_id and not db.execute("INSERT OR IGNORE INTO events VALUES(?)", (event_id,)).rowcount:
                pass
            elif action == "task":
                if db.execute("SELECT paused FROM control").fetchone()[0]:
                    raise ValueError("Сначала возобновите очередь")
                db.execute("INSERT INTO tasks(goal) VALUES(?)", (goal.strip(),))
            elif action == "pause" and number is not None:
                if not db.execute(
                    """UPDATE tasks SET status='paused',run=NULL,decision=NULL,held=1,
                        summary='Задание приостановлено владельцем.'
                        WHERE id=? AND status IN ('queued','running')""",
                    (number,),
                ).rowcount:
                    raise ValueError("Нет такой активной задачи")
            elif action in ("pause", "stopall"):
                db.execute("UPDATE control SET paused=1")
                status = "paused" if action == "pause" else "stopped"
                db.execute(
                    """UPDATE tasks SET status=?,run=NULL,decision=NULL,
                    summary='Остановлено владельцем. Предыдущий допуск отозван.'
                    WHERE status IN ('queued','running') OR
                    (?='stopped' AND status IN ('paused','ready'))""",
                    (status, status),
                )
            elif action == "stop":
                changed = db.execute(
                    """UPDATE tasks SET status='stopped',run=NULL,decision=NULL,
                    summary='Остановлено владельцем. Предыдущий допуск отозван.'
                    WHERE (id=? OR (? IS NULL AND status='running'))
                    AND status NOT IN ('done','stopped')""",
                    (number, number),
                ).rowcount
                if not changed:
                    raise ValueError("Нет такой активной задачи")
            elif number is None:
                db.execute("UPDATE control SET paused=0")
                db.execute("UPDATE tasks SET status='queued',stage='queued' WHERE status='paused' AND held=0")
            else:
                if db.execute("SELECT paused FROM control").fetchone()[0]:
                    raise ValueError("Сначала возобновите очередь")
                changed = db.execute(
                    """UPDATE tasks SET status='queued',stage='queued',decision=NULL,held=0,
                    run=NULL WHERE id=? AND (status IN ('stopped','blocked','paused')
                    OR (status='ready' AND pr_url IS NOT NULL))""",
                    (number,),
                ).rowcount
                if not changed:
                    raise ValueError("Возобновить можно только остановленную задачу")
        return self.snapshot()

    def recover(self):
        # Called only by the holder of the daemon lock.
        with self.db() as db:
            db.execute("""UPDATE tasks SET status='blocked',run=NULL,decision=NULL,
                summary='Прервано перезапуском. Требуется сверить результат и возобновить задачу.'
                WHERE status='running'""")

    def claim(self):
        with self.db() as db:
            if db.execute("SELECT paused FROM control").fetchone()[0]:
                return None
            if db.execute("SELECT 1 FROM tasks WHERE status='running'").fetchone():
                return None
            row = db.execute("SELECT * FROM tasks WHERE status='queued' ORDER BY id LIMIT 1").fetchone()
            if row is None:
                return None
            key = secrets.token_hex(12)
            db.execute(
                """UPDATE tasks SET status='running',run=?,stage='plan',decision=NULL,
                summary='' WHERE id=?""",
                (key, row["id"]),
            )
            job = Job(self, row["id"], key, row["goal"], row["tokens"], row["round"], row["pr_url"])
            job.previous_sha, job.submitting = row["sha"], bool(row["submitting"])
            return job


class Job:
    def __init__(self, store, number, key, goal, tokens, rounds, pr_url=None):
        self.store, self.id, self.key, self.goal = store, number, key, goal
        self.tokens, self.rounds = tokens, rounds
        self.pr_url = pr_url
        self.stage = "plan"
        self.shutdown = None

    def check(self):
        if self.shutdown and self.shutdown.is_set():
            raise Stopped()
        with self.store.db() as db:
            if not db.execute(
                """SELECT 1 FROM tasks, control WHERE tasks.id=? AND run=?
                    AND status='running' AND paused=0""",
                (self.id, self.key),
            ).fetchone():
                raise Stopped()

    def set(self, **fields):
        allowed = {
            "stage",
            "status",
            "round",
            "summary",
            "tokens",
            "pr_url",
            "sha",
            "branch",
            "decision",
            "submitting",
        }
        if not fields or set(fields) - allowed:
            raise ValueError("Unknown job field")
        with self.store.db() as db:
            assignments = ", ".join(f"{key}=?" for key in fields)
            changed = db.execute(
                f"""UPDATE tasks SET {assignments} WHERE id=? AND run=?
                AND status='running' AND (SELECT paused FROM control)=0""",
                (*fields.values(), self.id, self.key),
            ).rowcount
            if not changed:
                raise Stopped()
            if "stage" in fields or "status" in fields:
                db.execute(
                    """INSERT INTO history(task,stage,status,tokens,sha)
                    SELECT id,stage,status,tokens,sha FROM tasks WHERE id=?""",
                    (self.id,),
                )
        self.stage = fields.get("stage", self.stage)
        self.rounds = fields.get("round", self.rounds)
        self.tokens = fields.get("tokens", self.tokens)

    def remaining(self, value):
        with self.store.db() as db:
            db.execute("UPDATE control SET remaining=?,checked=unixepoch()", (value,))

    def approve(self, sha, decision):
        receipt = json.dumps({"sha": sha, "run": self.key, "review": decision}, ensure_ascii=False)
        self.set(sha=sha, decision=receipt)

    def require_approval(self, sha):
        self.check()
        with self.store.db() as db:
            row = db.execute(
                "SELECT decision FROM tasks WHERE id=? AND run=?", (self.id, self.key)
            ).fetchone()
        receipt = json.loads(row[0]) if row and row[0] else {}
        if (
            receipt.get("sha") != sha
            or receipt.get("run") != self.key
            or receipt.get("review", {}).get("verdict") != "approve"
        ):
            raise Blocked("Для этой версии нет действующего решения руководителя.")
