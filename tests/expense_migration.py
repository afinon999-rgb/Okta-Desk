"""Rehearse the 0032 to 0033 production handoff with the actual migration and SQLite."""
import hashlib
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

project = Path(__file__).resolve().parents[1]
ops = runpy.run_path(str(project/'deploy/reg-ru/migrate-staff-desk.py'))
change = ops['MIGRATIONS']['0033']
journal = ops['JOURNAL']


class ExpenseMigrationTest(unittest.TestCase):
    def test_interrupted_publication_keeps_backup_and_user_data(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            runtime = base/'runtime'
            data = base/'data'
            data.mkdir(mode=0o700)
            (runtime/'drizzle/meta').mkdir(parents=True)
            server = runtime/ops['SERVER']
            server.parent.mkdir(parents=True)
            server.write_bytes((project/ops['SERVER']).read_bytes())

            previous = json.loads((project/journal).read_text())
            previous['entries'] = [entry for entry in previous['entries'] if entry['idx'] <= 32]
            (runtime/journal).write_text(json.dumps(previous, indent=2))
            self.assertEqual(hashlib.sha256((runtime/journal).read_bytes()).hexdigest(), change.previous_journal)
            db_file = data/'desk.sqlite'
            with sqlite3.connect(db_file) as db:
                db.execute('CREATE TABLE _local_migrations(name TEXT PRIMARY KEY)')
                for entry in previous['entries']:
                    filename = entry['tag']+'.sql'
                    sql = (project/'drizzle'/filename).read_bytes()
                    (runtime/'drizzle'/filename).write_bytes(sql)
                    db.executescript(sql.decode())
                    db.execute('INSERT INTO _local_migrations VALUES(?)', (filename,))
                db.execute("INSERT INTO members(id,name,role,joined_at) VALUES('owner','Владелец','owner',1)")
                db.execute("INSERT INTO personal_notes(id,author,body,created_at,updated_at) VALUES('note','owner','До перехода',1,1)")
            contract = {f.relative_to(runtime).as_posix(): hashlib.sha256(f.read_bytes()).hexdigest()
                        for f in runtime.rglob('*') if f.is_file()}
            config = base/'contract.json'
            config.write_text(json.dumps(contract))

            def run():
                def migrate(sql, expected):
                    ops['migrate_db'](data, sql, expected, change)
                ops['apply'](runtime, config, project, migrate, change)

            def interrupted(path, payload):
                if path == config:
                    raise OSError('fixture interruption before publishing the contract')
                ops['replace_file'](path, payload)

            with patch.dict(ops['apply'].__globals__, replace_file=interrupted):
                with self.assertRaisesRegex(OSError, 'fixture interruption'):
                    run()
            self.assertEqual(json.loads(config.read_text()), contract)
            backup = data/'backups'/change.backup
            self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
            copy_hash = hashlib.sha256(backup.read_bytes()).hexdigest()
            with sqlite3.connect(backup.as_uri()+'?mode=ro', uri=True) as copy:
                self.assertEqual(copy.execute('SELECT body FROM personal_notes').fetchall(), [('До перехода',)])
                self.assertEqual(copy.execute("SELECT name FROM sqlite_schema WHERE name LIKE 'expense_%'").fetchall(), [])

            with sqlite3.connect(db_file) as db:
                db.execute("""INSERT INTO expense_entries(id,owner_id,author,scope,amount_kopecks,description,category,day)
                              VALUES('e','owner','owner','personal',21050,'Кофе','cafe','2026-11-28')""")
            run()
            run()
            with sqlite3.connect(db_file) as db:
                self.assertEqual(db.execute('SELECT amount_kopecks FROM expense_entries').fetchall(), [(21050,)])
                self.assertEqual(db.execute('SELECT body FROM personal_notes').fetchall(), [('До перехода',)])
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            self.assertEqual(json.loads(config.read_text()), contract | change.files)
            self.assertEqual(hashlib.sha256(backup.read_bytes()).hexdigest(), copy_hash)

            # On an already-migrated database a missing pre-change backup cannot be replaced with a new one.
            backup.unlink()
            with self.assertRaisesRegex(ValueError, 'резервную копию'):
                run()
            self.assertFalse(backup.exists())


if __name__ == '__main__':
    unittest.main()
