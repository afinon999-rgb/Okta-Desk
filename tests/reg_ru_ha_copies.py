"""Stopped, synthetic snapshots only."""
from contextlib import closing
import fcntl
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest

CHECK = Path(__file__).resolve().parents[1] / "deploy/reg-ru/ha/compare-offline.py"
PENDING = Path("pending-attachments-v1/synthetic-only")


class Copies(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.a = Path(tmp.name) / "a/live"
        self.b = Path(tmp.name) / "b/live"
        (self.a / PENDING.parent).mkdir(parents=True)
        (self.a / PENDING).write_bytes(b"synthetic-only")
        (self.a / "restore-complete").write_bytes(b"ok\n")
        (self.a / "storage-backend.json").write_bytes(b'["https://example.invalid","lab","sample"]')
        (self.a / ".ha-writer").touch()
        with closing(sqlite3.connect(self.a / "desk.sqlite")) as db:
            db.executescript("CREATE TABLE a(id INTEGER PRIMARY KEY); CREATE TABLE b(id REFERENCES a);")
        shutil.copytree(self.a, self.b)

    def check(self, ok=False, right=None):
        result = subprocess.run([sys.executable, "-B", CHECK, self.a, right or self.b],
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0 if ok else 1)
        if not ok:
            self.assertEqual(result.stdout, b"")
            self.assertEqual(result.stderr, "Проверка копий не пройдена. Переключение запрещено.\n".encode())

    def test_equal_and_same_size_change(self):
        self.check(ok=True)
        (self.b / PENDING).write_bytes(b"Synthetic-only")
        self.check()
        (self.b / PENDING).unlink()
        self.check()

    def test_missing_or_unprepared(self):
        for name in ("desk.sqlite", "restore-complete", "storage-backend.json", PENDING.parent):
            with self.subTest(name=name):
                moved = self.a.parent / "removed"
                (self.a / name).rename(moved)
                self.check()
                moved.rename(self.a / name)
        for root in (self.a, self.b):
            (root / "storage-backend.json").write_bytes(b"[]")
        self.check()

    def test_aliases_and_writer(self):
        self.check(right=self.a)
        with (self.a / ".ha-writer").open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.check()
        path = self.b / PENDING
        path.unlink()
        path.symlink_to(self.a / PENDING)
        self.check()
        path.unlink()
        path.hardlink_to(self.a / PENDING)
        self.check()

    def test_identical_invalid_databases(self):
        for root in (self.a, self.b):
            with closing(sqlite3.connect(root / "desk.sqlite")) as db:
                db.executescript("PRAGMA foreign_keys=OFF; INSERT INTO b VALUES(42);")
        self.check()
        for root in (self.a, self.b):
            (root / "desk.sqlite").write_bytes(b"not sqlite")
        self.check()

    def test_wal_read_on_disposable_copies_only(self):
        staging = self.a.parent / "staging"
        shutil.copytree(self.a, staging)
        with closing(sqlite3.connect(staging / "desk.sqlite")) as db:
            db.executescript("PRAGMA journal_mode=WAL; INSERT INTO a VALUES(42);")
            for root in (self.a, self.b):
                shutil.copytree(staging, root, dirs_exist_ok=True)
        wal = self.b / "desk.sqlite-wal"
        original = wal.read_bytes()
        self.check(ok=True)
        self.assertEqual(wal.read_bytes(), original)
        wal.unlink()
        self.check()


if __name__ == "__main__":
    unittest.main()
