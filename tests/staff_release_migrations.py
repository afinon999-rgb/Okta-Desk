"""Rehearse web-v53 to the staff release with the package journal and real migrations."""
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import sqlite3
import tempfile

root = Path(__file__).resolve().parents[1]
ops = runpy.run_path(str(root/'deploy/reg-ru/migrate-staff-desk.py'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory() as work:
    base = Path(work)
    runtime, data = base/'runtime', base/'data'
    data.mkdir()
    (runtime/'drizzle/meta').mkdir(parents=True)
    for name in (ops['SERVER'], 'dist/reg-ru/s3.mjs'):
        file = runtime/name
        file.parent.mkdir(parents=True, exist_ok=True)
        if name == ops['SERVER']:
            shutil.copyfile(root/name, file)
        else:
            file.write_text('// Synthetic previous storage adapter')
    journal = ops['JOURNAL']
    old = json.loads((root/journal).read_text())
    old['entries'] = [entry for entry in old['entries'] if entry['idx'] <= 33]
    (runtime/journal).write_text(json.dumps(old, indent=2))
    with sqlite3.connect(data/'desk.sqlite') as db:
        db.execute('CREATE TABLE _local_migrations(name TEXT PRIMARY KEY)')
        for entry in old['entries']:
            name = entry['tag']+'.sql'
            snapshot = f"{entry['idx']:04}_snapshot.json"
            shutil.copyfile(root/'drizzle'/name, runtime/'drizzle'/name)
            shutil.copyfile(root/'drizzle/meta'/snapshot, runtime/'drizzle/meta'/snapshot)
            db.executescript((runtime/'drizzle'/name).read_text())
            db.execute('INSERT INTO _local_migrations VALUES(?)', (name,))
        db.execute("INSERT INTO members(id,name,role,joined_at) VALUES('sample','Тест','cook',1)")
        db.execute("INSERT INTO poker_wallets(member_id,balance,daily_day) VALUES('sample',125,'2026-12-01')")
        db.execute("INSERT INTO topics(id,title,description,area,created_at) VALUES('preserved','Обычная тема','','kitchen',1)")
        db.execute("INSERT INTO messages(topic_id,author,body,created_at,token) VALUES('preserved','sample','Синтетическое сообщение',1,'sample-seed')")
        db.execute("INSERT INTO support_reports(id,workspace,author,description,created_at,updated_at) VALUES('sample-report','brew','sample','Пример',1,1)")
    contract = {p.relative_to(runtime).as_posix():digest(p) for p in runtime.rglob('*') if p.is_file()}
    config = base/'contract.json'
    config.write_text(json.dumps(contract))
    for stage in ('0034', '0035', '0036', '0037', '0038', '0039'):
        change = ops['MIGRATIONS'][stage]

        def apply_stage():
            ops['apply'](runtime, config, root, lambda sql, expected: ops['migrate_db'](data, sql, expected, change), change)

        adapter = runtime/'dist/reg-ru/s3.mjs'
        if stage == '0038':
            # Production received 0035 before the adapter's current bytes existed.
            # The latest migration must close that gap rather than relying on a
            # fresh rehearsal that applied 0035 with today's adapter.
            adapter.write_text('// Synthetic previous storage adapter')
            config.write_text(json.dumps({**json.loads(config.read_text()),
                                          'dist/reg-ru/s3.mjs': digest(adapter)}))
        apply_stage()
        if stage == '0038':
            assert digest(adapter) == digest(root/'dist/reg-ru/s3.mjs')
            assert json.loads(config.read_text())['dist/reg-ru/s3.mjs'] == digest(adapter)
        backup = data/'backups'/change.backup
        before = digest(backup)
        assert backup.stat().st_mode & 0o777 == 0o600
        with sqlite3.connect(backup.as_uri()+'?mode=ro', uri=True) as db:
            assert db.execute('PRAGMA quick_check').fetchall() == [('ok',)]
            assert db.execute('SELECT body FROM messages').fetchall() == [('Синтетическое сообщение',)]
            assert db.execute('SELECT COUNT(*) FROM _local_migrations').fetchone()[0] == int(stage)
        if stage == '0038':
            with sqlite3.connect(data/'desk.sqlite') as db:
                db.execute('PRAGMA foreign_keys=ON')
                db.execute("INSERT INTO topics(id,title,description,area,created_at,parent_id) VALUES('nested','Вложенная тема','','kitchen',2,'preserved')")
                try:
                    db.execute("INSERT INTO topics(id,title,description,area,created_at,parent_id) VALUES('orphan','Ошибка','','kitchen',3,'missing')")
                except sqlite3.IntegrityError:
                    pass
                else:
                    raise AssertionError('orphan group topic accepted')
            # Also reproduce the interrupted web-v85 upgrade: SQLite and its
            # backup are already 0038, while the managed adapter and publish
            # contract still contain the previous bytes. The resumable migration
            # must preserve the backup and nested topic while finishing only the
            # remaining managed files.
            adapter.write_text('// Synthetic previous storage adapter')
            config.write_text(json.dumps({**json.loads(config.read_text()),
                                          'dist/reg-ru/s3.mjs': digest(adapter)}))
        apply_stage()
        assert digest(backup) == before
        if stage == '0038':
            assert digest(adapter) == digest(root/'dist/reg-ru/s3.mjs')
            assert json.loads(config.read_text())['dist/reg-ru/s3.mjs'] == digest(adapter)
    with sqlite3.connect(data/'desk.sqlite') as db:
        assert db.execute('PRAGMA foreign_key_check').fetchall() == []
        assert db.execute('SELECT count(*) FROM poker_calendar WHERE activated_on=date(\'now\',\'+3 hours\') AND reset_on=\'\'').fetchone() == (1,)
        assert db.execute('SELECT description,verification,feedback FROM support_reports').fetchall() == [('Пример','none','')]
        for table in ('support_report_messages', 'schedule_extra_hours', 'dish_stocks', 'warehouse_links'):
            assert db.execute('SELECT COUNT(*) FROM '+table).fetchone() == (0,)
        assert db.execute('SELECT balance FROM poker_wallets').fetchall() == [(125,)]
        assert db.execute("SELECT title,department_access FROM topics WHERE department_access IS NOT NULL OR id='preserved' ORDER BY id").fetchall() == [('Окта бар','bar'),('Окта повара','kitchen'),('Обычная тема',None)]
        assert db.execute("SELECT parent_id FROM topics WHERE id='preserved'").fetchone() == (None,)
        assert db.execute("SELECT parent_id FROM topics WHERE id='nested'").fetchone() == ('preserved',)
        assert db.execute("SELECT name FROM pragma_index_info('group_topics_parent')").fetchall() == [('parent_id',)]
        assert db.execute('SELECT COUNT(*) FROM okta_push_targets').fetchone() == (0,)
    assert digest(runtime/'dist/reg-ru/s3.mjs') == digest(root/'dist/reg-ru/s3.mjs')
