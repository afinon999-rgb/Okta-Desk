"""Compare two quiescent lab snapshots. Never mount or query a live DRBD peer."""
from contextlib import ExitStack, closing
import fcntl
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import stat
import sys
import tempfile


def require(condition):
    if not condition:
        raise ValueError("unsafe or inconsistent snapshot")


def inventory(root):
    device = root.stat().st_dev
    result = {}

    def visit(path):
        info = path.lstat()
        require(info.st_dev == device)
        directory = stat.S_ISDIR(info.st_mode)
        require(directory or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1))
        result[path.relative_to(root)] = (directory, info.st_ino, info.st_size,
                                         info.st_mtime_ns, info.st_ctime_ns)
        if directory:
            for child in path.iterdir():
                visit(child)

    visit(root)
    return result


def verify_database(root):
    # Opening SQLite can recover or checkpoint a journal. Only open a private copy.
    with tempfile.TemporaryDirectory() as tmp:
        for suffix in ("", "-wal", "-shm", "-journal"):
            name = "desk.sqlite" + suffix
            if (root / name).exists():
                shutil.copyfile(root / name, Path(tmp) / name)
        with closing(sqlite3.connect(Path(tmp) / "desk.sqlite")) as db:
            require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)])
            require(db.execute("PRAGMA foreign_key_check").fetchone() is None)
            require(db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").fetchone())


def snapshot(root, locks):
    before = inventory(root)
    require((root / "pending-attachments-v1").is_dir())
    require((root / "desk.sqlite").is_file() and (root / "desk.sqlite").stat().st_size > 0)
    lock = root / ".ha-writer"
    if lock.exists():
        fcntl.flock(locks.enter_context(lock.open("rb")), fcntl.LOCK_SH | fcntl.LOCK_NB)
    require((root / "restore-complete").read_bytes().strip() in (b"ok", b"fresh"))
    identity = json.loads((root / "storage-backend.json").read_bytes())
    require(isinstance(identity, list) and len(identity) == 3
            and all(isinstance(item, str) and item.strip() for item in identity))
    verify_database(root)
    contents = {}
    for name, (directory, *_) in before.items():
        if directory:
            contents[name] = None
        else:
            with (root / name).open("rb") as file:
                contents[name] = hashlib.file_digest(file, "sha256").digest()
    return before, contents


def compare(first, second):
    for root in (first, second):
        require(root.is_dir() and not any(p.is_symlink() for p in (root, *root.parents)))
    require(not first.samefile(second) and first.resolve() not in second.resolve().parents
            and second.resolve() not in first.resolve().parents)
    with ExitStack() as locks:
        a, left = snapshot(first, locks)
        b, right = snapshot(second, locks)
        require(left == right and a == inventory(first) and b == inventory(second))


if __name__ == "__main__":
    try:
        compare(*map(Path, sys.argv[1:]))
    except Exception:
        sys.exit("Проверка копий не пройдена. Переключение запрещено.")
    print("Содержимое двух учебных копий совпадает. Проверки SQLite пройдены.")
