"""Exercise the actual administrative migration on a previous SQLite installation."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import sqlite3
import tempfile
from unittest.mock import patch
from uuid import uuid4

root = Path(__file__).resolve().parents[1]
ops = runpy.run_path(str(root/'deploy/reg-ru/migrate-staff-desk.py'))
sql_name, journal = ops['SQL'], ops['JOURNAL']
hash_data = lambda data: hashlib.sha256(data).hexdigest()
with tempfile.TemporaryDirectory() as directory:
    temp = Path(directory)
    runtime, data, release = temp/'runtime', temp/'state/live', temp/'release'
    for path in (runtime/'drizzle/meta', data, release/'drizzle/meta', runtime/'deploy/reg-ru', release/'deploy/reg-ru'):
        path.mkdir(parents=True)
    schema = root/'drizzle'
    # This operator consumes the historical 0032 payload on a 0031 installation.
    # Later releases extend the journal without changing either of these inputs.
    current_journal = json.loads((root/journal).read_text())
    def journal_at(index):
        entries = [entry for entry in current_journal['entries'] if entry['idx'] <= index]
        return json.dumps({**current_journal, 'entries': entries}, indent=2).encode()
    (runtime/journal).write_bytes(journal_at(31))
    immutable = temp/'baseline-journal'
    os.link(runtime/journal, immutable)
    for entry in current_journal['entries']:
        if entry['idx'] <= 31:
            sql = schema/(entry['tag']+'.sql')
            (runtime/'drizzle'/sql.name).write_bytes(sql.read_bytes())
    for name in ops['FILES']:
        (release/name).write_bytes(journal_at(32) if name == journal else (root/name).read_bytes())
    launch = root/ops['SERVER']
    old_launch = launch.read_text().replace('\n    OR EXISTS(SELECT 1 FROM support_reports WHERE object_key IS NOT NULL)', '')
    (runtime/ops['SERVER']).write_text(old_launch)
    contract = {p.relative_to(runtime).as_posix():hash_data(p.read_bytes()) for p in runtime.rglob('*') if p.is_file()}
    contract_file = temp/'contract.json'
    contract_file.write_text(json.dumps(contract))
    with sqlite3.connect(data/'desk.sqlite') as db:
        db.execute('CREATE TABLE _local_migrations(name TEXT PRIMARY KEY)')
        for sql in sorted((runtime/'drizzle').glob('*.sql')):
            db.executescript(sql.read_text())
            db.execute('INSERT INTO _local_migrations VALUES(?)',(sql.name,))
        db.execute("INSERT INTO members(id,name,role,joined_at) VALUES('actor','Анна','manager',1)")
    settings = temp/'runtime.env'
    settings.touch(mode=0o600)
    # A stale database one level up must never be selected, even when it exists.
    decoy = data.parent/'desk.sqlite'
    decoy.write_bytes(b'older installation')
    settings.write_text(f'OTHER_SETTING=ignored\nOKTA_DATA_DIR="{data}"\n')
    def migrate(sql, names):
        operation = ops['migrate_service_database']
        def as_fixture_user(account, action):
            assert account == 'fixture-service'
            action()
        with patch.dict(operation.__globals__, as_user=as_fixture_user):
            operation(settings, 'fixture-service', sql, names)
    run = lambda: ops['apply'](runtime, contract_file, release, migrate)
    checked = (release/sql_name).read_bytes()
    (release/sql_name).write_bytes(b'changed')
    try:
        run()
        raise AssertionError('unknown migration accepted')
    except ValueError:
        assert json.loads(contract_file.read_text()) == contract
    (release/sql_name).write_bytes(checked)
    run()
    assert (runtime/journal).read_bytes() == (release/journal).read_bytes()
    assert hash_data(immutable.read_bytes()) == ops['OLD_JOURNAL']
    assert json.loads(contract_file.read_text()) == (contract | ops['FILES'])
    backups = list((data/'backups').glob('*.sqlite'))
    assert len(backups) == 1 and backups[0].stat().st_mode & 0o777 == 0o600
    with sqlite3.connect(backups[0]) as old:
        assert old.execute('SELECT name FROM members').fetchone() == ('Анна',)
        assert not old.execute("SELECT 1 FROM sqlite_schema WHERE name='personal_notes'").fetchone()
    with sqlite3.connect(data/'desk.sqlite') as db:
        assert db.execute('SELECT name FROM members').fetchone() == ('Анна',)
        db.execute("INSERT INTO personal_notes(id,author,body,created_at,updated_at) VALUES('n','actor','Запись',1,1)")
    run()
    with sqlite3.connect(data/'desk.sqlite') as db:
        assert db.execute('SELECT body FROM personal_notes').fetchone() == ('Запись',)
        assert db.execute('PRAGMA foreign_key_check').fetchall() == []
    assert hash_data(immutable.read_bytes()) == ops['OLD_JOURNAL']
    assert decoy.read_bytes() == b'older installation' and not (data.parent/'backups').exists()

    # After a restore the service can use a completely different state directory.
    restored_dir = temp/'restored state'
    restored_dir.mkdir()
    (restored_dir/'desk.sqlite').write_bytes(backups[0].read_bytes())
    settings.write_text(f"OKTA_DATA_DIR='{restored_dir}'\n")
    run()
    with sqlite3.connect(restored_dir/'desk.sqlite') as restored:
        assert restored.execute('SELECT name FROM members').fetchone() == ('Анна',)
        assert restored.execute('SELECT COUNT(*) FROM personal_notes').fetchone() == (0,)
    assert (restored_dir/'backups'/backups[0].name).is_file()
    for bad in ('', 'OKTA_DATA_DIR=relative', 'OKTA_DATA_DIR="/unclosed',
                f'OKTA_DATA_DIR={data}\nOKTA_DATA_DIR={restored_dir}'):
        settings.write_text(bad)
        try:
            run()
            raise AssertionError('invalid configured data directory accepted')
        except ValueError:
            pass

    shot = (root/'public/desk-favicon-32.png').read_bytes()
    objects = temp/'original-objects'
    key = 'files/'+str(uuid4())+'/'+str(uuid4())
    object_file = objects/key
    object_file.parent.mkdir(parents=True)
    with sqlite3.connect(data/'desk.sqlite') as db:
        db.execute('INSERT INTO support_reports(id,workspace,description,created_at,updated_at,object_key,mime,size,digest) VALUES(?,?,?,?,?,?,?,?,?)',
                   (str(uuid4()),'brew','Описание',1,1,key,'image/png',len(shot),hash_data(shot)))
    restore = runpy.run_path(str(root/'deploy/reg-ru/restore.py'))['restore']
    restore.__globals__['MIGRATIONS'] = runtime/'drizzle'
    for incorrect in (None, b'x'*len(shot)):
        if incorrect:
            object_file.write_bytes(incorrect)
        try:
            restore(data/'desk.sqlite', objects, temp/'restored')
            raise AssertionError('incomplete backup accepted')
        except ValueError:
            assert not (temp/'restored').exists()
    object_file.write_bytes(shot)
    wrapping = os.urandom(32)
    fingerprint = hash_data(wrapping)
    locator = '-'.join([fingerprint[:8],fingerprint[8:12],'0'+fingerprint[13:16],fingerprint[16:20],fingerprint[20:32]])
    wrapping_file = objects/'files/735fef69-9045-0000-8000-19c519f180ac'/locator
    with sqlite3.connect(data/'desk.sqlite') as db:
        db.execute('INSERT INTO settings(id) VALUES(?)', ('bot-wrap-v1/'+fingerprint,))
    wrapping_file.parent.mkdir(parents=True)
    for candidate in (None, b'x'*32):
        if candidate:
            wrapping_file.write_bytes(candidate)
        try:
            restore(data/'desk.sqlite', objects, temp/'restored')
            raise AssertionError('missing or damaged bot wrapping key accepted')
        except ValueError:
            assert not (temp/'restored').exists()
    wrapping_file.write_bytes(wrapping)
    restore(data/'desk.sqlite', objects, temp/'restored')
    assert (temp/'restored/objects'/wrapping_file.relative_to(objects)).read_bytes() == wrapping
    assert (temp/'restored/objects'/key).read_bytes() == shot
