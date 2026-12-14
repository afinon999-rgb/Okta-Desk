"""Apply a reviewed, checksum-pinned additive migration to a managed REG.RU installation."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import stat
import sys
import tempfile
from typing import NamedTuple

SQL = 'drizzle/0032_staff_support_and_private_notes.sql'
JOURNAL = 'drizzle/meta/_journal.json'
SERVER = 'deploy/reg-ru/server.mjs'
OLD_SERVER = 'd03fa587c862358acc25b8114ddf5d0830195827ff1d8d98a6775172241bbdce'
OLD_JOURNAL = 'efe3d3d1d1edf1eb35e9174517259c96e29f7fe33cf690ee84a0384f6bffb554'
FILES = {SERVER: 'd1f10dc7bdc870b71bcffcd43a2683ab3db6d14924c08da84b6d88c358ef8ddc',
         SQL: '19cbb2841ef1ce805ec48036515c6704326fa12401bc000d66a291a0cca5b2be',
         'drizzle/meta/0032_snapshot.json': '1b3e4ac0549f8c726feea9ce8c47588152899982bd2ebdc575271bff606cab4d',
         JOURNAL: '1963a89ea011badb6a0aa8b0f98332899f2e1f29e899ff872d3b627c46164bca'}


class Migration(NamedTuple):
    sql: str
    previous_journal: str
    previous_server: str
    files: dict
    backup: str
    checks: tuple
    ready: str


STAFF = Migration(SQL, OLD_JOURNAL, OLD_SERVER, FILES, 'before-staff-desk-0032.sqlite', (
    'SELECT id,workspace,author,description,object_key,version FROM support_reports LIMIT 0',
    'SELECT id,author,body,due_at,next_push,version FROM personal_notes LIMIT 0',
), 'OKTA_DESK_STAFF_SCHEMA_READY')
EXPENSE_SQL = 'drizzle/0033_expense_ledger.sql'
EXPENSES = Migration(EXPENSE_SQL, FILES[JOURNAL], FILES[SERVER], {
    EXPENSE_SQL: '8a83d2e45e24a81600799ef597ba766b2d25b9da5f6f00884208ef0c83cbdc39',
    'drizzle/meta/0033_snapshot.json': '5bf2de9435f469a896404de73a21f2c9653ccc5d26968048b2050f66e80c846c',
    JOURNAL: '51f7d428b9476e1896598945c673df9afe9cf618cff855c72cf671db0d3bc814',
}, 'before-expense-ledger-0033.sqlite', (
    'SELECT id,seq,owner_id,scope,author,amount_kopecks,description,category,day FROM expense_entries LIMIT 0',
    'SELECT id,owner_id,member_id,status FROM expense_memberships LIMIT 0',
), 'OKTA_DESK_EXPENSE_SCHEMA_READY')
TASK_SQL = 'drizzle/0034_task_discussions.sql'
TASKS = Migration(TASK_SQL, EXPENSES.files[JOURNAL], EXPENSES.previous_server, {
    TASK_SQL: 'b34e2bf761ff0637f985f4a8593aa04de27655ed0277db702deb19779463b007',
    'drizzle/meta/0034_snapshot.json': 'fa88d61e49207d934fc1fa0969f10d1fe254181b01080a52aaa1154d9ee45ae4',
    JOURNAL: 'bd5c586dd5aabefa41c3d2890d0aeaa140f20ecfb2b45c85793d1791f602b0ce',
}, 'before-task-discussions-0034.sqlite', (
    'SELECT seq,task_id,author,body FROM task_comments LIMIT 0',
    'SELECT assignment_notice_at FROM tasks LIMIT 0',
    'SELECT tasks_only FROM venues LIMIT 0',
), 'OKTA_DESK_TASK_SCHEMA_READY')
CHAT_SQL = 'drizzle/0035_department_chats.sql'
CHATS = Migration(CHAT_SQL, TASKS.files[JOURNAL], TASKS.previous_server, {
    'dist/reg-ru/s3.mjs': '8e260c9d7533f0ca91d2ee159aadd5e07136f067e33f62d194aeebcdee9f8ff8',
    CHAT_SQL: 'fb8754bed7bf117a885a5a41131b53a8ea6628f4b6c37d4a1c5096fc4473ffec',
    'drizzle/meta/0035_snapshot.json': '1a82c7ad14236ce769a55315395760d6a78235f74f00b325513accf5aae2a3fd',
    JOURNAL: 'fcc33e111043a8b0273402ac4ff019b9a545680c60b245815d0f2e2fdd91ccfb',
}, 'before-department-chats-0035.sqlite', (
    'SELECT topic_id,member_id,through_seq FROM direct_room_hides LIMIT 0',
    'SELECT department_access FROM topics LIMIT 0',
), 'OKTA_DESK_CHAT_SCHEMA_READY')
PERIOD_SQL = 'drizzle/0036_poker_period_and_staff_feedback.sql'
PERIOD = Migration(PERIOD_SQL, CHATS.files[JOURNAL], CHATS.previous_server, {
    PERIOD_SQL: 'b76340acf21a8aba873865d18230bbfd67438ce6505b2c8660ce361b2235002e',
    'drizzle/meta/0036_snapshot.json': 'bf657d746025ae11f8bf579b80ae59a2669327c8c32809f7d568e32fb3553668',
    JOURNAL: 'bcd5202ca854f06db7cb1ef375aed6eeb97c581dae148b566a73fd5a71b573fd',
}, 'before-poker-and-feedback-0036.sqlite', (
    'SELECT activated_on,reset_on FROM poker_calendar WHERE id=1',
    'SELECT verification,feedback FROM support_reports LIMIT 0',
), 'OKTA_DESK_POKER_FEEDBACK_SCHEMA_READY')
WORK_SQL = 'drizzle/0037_support_and_work_updates.sql'
WORK = Migration(WORK_SQL, PERIOD.files[JOURNAL], PERIOD.previous_server, {
    WORK_SQL: '005dc3c4d1c4e8cdbdbe384351708c288775c61f3593e8cb1223eefddbfb2595',
    'drizzle/meta/0037_snapshot.json': 'c4ccbdb187fffa38854abb7a396fcad6b5b8a34437bad9c36a791f95c683fd05',
    JOURNAL: '397f8437fb808a54d4632397eabf1350defe0956f37726bd07768177021277b2',
}, 'before-support-and-work-0037.sqlite', (
    'SELECT report_id,author,body FROM support_report_messages LIMIT 0',
    'SELECT workspace,area,day,member_id,minutes FROM schedule_extra_hours LIMIT 0',
    'SELECT workspace,branch,item_key,count_id,quantity FROM dish_stocks LIMIT 0',
    'SELECT dish_count_id FROM board_entries LIMIT 0',
    'SELECT id,url,version FROM warehouse_links LIMIT 0',
), 'OKTA_DESK_SUPPORT_WORK_SCHEMA_READY')
GROUP_TOPIC_SQL = 'drizzle/0038_group_topics.sql'
GROUP_TOPICS = Migration(GROUP_TOPIC_SQL, WORK.files[JOURNAL], WORK.previous_server, {
    # The adapter changed after 0035 had already been applied on production.
    # Carry it in the latest resumable migration so the publish contract can
    # converge without rerunning the old schema transitions.
    'dist/reg-ru/s3.mjs': CHATS.files['dist/reg-ru/s3.mjs'],
    GROUP_TOPIC_SQL: '426abd7aa7d8d9e6524bbe31955745ae9bd35da63622fe76cbb0eebb3b684256',
    'drizzle/meta/0038_snapshot.json': 'c3dc613a73340ec19cb699dda4532240cf07bab47850688641add46cf3464043',
    JOURNAL: '47cf8a23d8f6155273afa51d5fff53a7eb564ab2f03a8658ef536f3c6d8ca5c8',
}, 'before-group-topics-0038.sqlite', (
    'SELECT id,parent_id FROM topics LIMIT 0',
), 'OKTA_DESK_GROUP_TOPICS_SCHEMA_READY')
ANDROID_PUSH_SQL = 'drizzle/0039_android_notifications.sql'
ANDROID_PUSH = Migration(ANDROID_PUSH_SQL, GROUP_TOPICS.files[JOURNAL], GROUP_TOPICS.previous_server, {
    ANDROID_PUSH_SQL: 'edddd604ddd73753a90b8f7f93d487fe6f178207510805cd053c7125133e0b51',
    'drizzle/meta/0039_snapshot.json': '5b435bc34e263995c47cff222323fdb19b17fa8bb2fda3e935f8199996c076ae',
    JOURNAL: '250be18c01f67cefc9024dde8ec689b7d2dfe606e6f29dafce24ce783fa96671',
}, 'before-android-notifications-0039.sqlite', (
    'SELECT id,session_digest,device_digest,token FROM android_push_devices LIMIT 0',
    'SELECT id,device_id,presented_at FROM android_push_receipts LIMIT 0',
    'SELECT member_id,transport FROM okta_push_targets LIMIT 0',
), 'OKTA_DESK_ANDROID_PUSH_SCHEMA_READY')
MIGRATIONS = {'0032': STAFF, '0033': EXPENSES, '0034': TASKS, '0035': CHATS, '0036': PERIOD, '0037': WORK,
              '0038': GROUP_TOPICS, '0039': ANDROID_PUSH}
SETTINGS = Path('/etc/okta-desk/runtime.env')
DESK = Path('/srv/okta-desk')
PUBLISH = Path('/srv/okta-desk-publish')


def configured_data_dir(settings):
    with os.fdopen(os.open(settings, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), encoding='utf-8') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError('Проверьте владельца и права файла настроек службы.')
        values = [line.partition('=')[2].strip() for line in file
                  if line.partition('=')[0].strip() == 'OKTA_DATA_DIR']
    if len(values) != 1 or not values[0]:
        raise ValueError('Укажите один OKTA_DATA_DIR в настройках службы.')
    value = values[0]
    # stage.py writes double-quoted EnvironmentFile values. Restores can use plain paths.
    if value.startswith('"') and re.fullmatch(r'"(?:\\.|[^"\\])*"', value):
        value = re.sub(r'\\(["$\\`])', r'\1', value[1:-1])
    elif value.startswith("'") and re.fullmatch(r"'[^']*'", value):
        value = value[1:-1]
    elif value.startswith(('"', "'")) or value.endswith('\\'):
        raise ValueError('Проверьте формат OKTA_DATA_DIR в настройках службы.')
    else:
        value = re.sub(r'\\(.)', r'\1', value)
    directory = Path(value)
    if not directory.is_absolute():
        raise ValueError('OKTA_DATA_DIR должен указывать на абсолютный путь.')
    return directory


def migrate_db(directory, sql, expected, change=STAFF):
    name = Path(change.sql).name
    source = (directory/'desk.sqlite').as_uri() + '?mode=rw'
    backup = directory/'backups'/change.backup
    with contextlib.closing(sqlite3.connect(source, uri=True, timeout=30)) as db:
        applied = {r[0] for r in db.execute('SELECT name FROM _local_migrations')}
        if applied - {name} != expected:
            raise ValueError('Журнал SQLite отличается от предыдущего выпуска.')
        backup.parent.mkdir(mode=0o700, exist_ok=True)
        if not backup.exists():
            if name in applied:
                raise ValueError('Миграция уже записана, требуется проверить резервную копию.')
            with tempfile.TemporaryDirectory(dir=backup.parent) as folder:
                temp = Path(folder)/'backup.sqlite'
                with contextlib.closing(sqlite3.connect(temp)) as copy:
                    db.backup(copy)
                    if copy.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                        raise ValueError('Копия SQLite не прошла проверку.')
                temp.chmod(0o600)
                os.link(temp, backup)
        with contextlib.closing(sqlite3.connect(backup.as_uri()+'?mode=ro', uri=True)) as copy:
            if ({r[0] for r in copy.execute('SELECT name FROM _local_migrations')} != expected
                    or copy.execute('PRAGMA quick_check').fetchall() != [('ok',)]):
                raise ValueError('Копия до миграции не подтверждена.')
        db.execute('PRAGMA foreign_keys=ON')
        with db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM _local_migrations WHERE name=?', (name,)).fetchone():
                for statement in sql.split('--> statement-breakpoint'):
                    if statement.strip():
                        db.execute(statement)
                db.execute('INSERT INTO _local_migrations(name) VALUES(?)', (name,))
            for query in change.checks:
                db.execute(query)


def replace_file(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temp = Path(file.name)
        try:
            file.write(data)
            file.flush()
            os.fchmod(file.fileno(), 0o644)
            os.fsync(file.fileno())
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def migration_payload(name, data, change):
    if name != JOURNAL or hashlib.sha256(data).hexdigest() == change.files[JOURNAL]:
        return data
    journal = json.loads(data)
    target = Path(change.sql).stem
    entries = journal['entries']
    end = next((i + 1 for i, entry in enumerate(entries) if entry['tag'] == target), None)
    return json.dumps({**journal, 'entries': entries[:end]}, indent=2).encode() if end else data


def apply(runtime, contract_file, release, migrate, change=STAFF):
    files = change.files
    contract = json.loads(contract_file.read_text())
    if contract.get(JOURNAL) not in (change.previous_journal, files[JOURNAL]):
        raise ValueError('Действующая схема не соответствует выбранному переходу.')
    if contract.get(SERVER) not in (change.previous_server, files.get(SERVER, change.previous_server)):
        raise ValueError('Пусковой файл отличается от проверенного рабочего сервиса.')
    payload = {name: migration_payload(name, (release/name).read_bytes(), change) for name in files}
    if any(hashlib.sha256(payload[name]).hexdigest() != digest for name, digest in files.items()):
        raise ValueError('Файлы миграции отличаются от проверенных.')
    expected = {Path(name).name for name in contract if name.startswith('drizzle/') and name.endswith('.sql') and name != change.sql}
    old_files = set(contract) - files.keys()
    actual_schema = {f.relative_to(runtime).as_posix() for f in (runtime/'drizzle').rglob('*') if f.is_file()}
    if actual_schema - files.keys() != {name for name in old_files if name.startswith('drizzle/')}:
        raise ValueError('Набор миграций на сервере изменился.')
    for name in set(contract) | files.keys():
        if not name.startswith(('deploy/reg-ru/', 'dist/reg-ru/', 'scripts/', 'drizzle/')) or '..' in Path(name).parts:
            raise ValueError('Неожиданный путь в настройках публикации.')
        file = runtime/name
        # A restart after the SQL transaction can safely finish interrupted metadata writes.
        if not file.exists() and name in files and name not in contract:
            continue
        allowed = {contract.get(name), files.get(name)}
        if file.is_symlink() or hashlib.sha256(file.read_bytes()).hexdigest() not in allowed:
            raise ValueError('Файлы действующей установки изменились: '+name)
    migrate(payload[change.sql].decode(), expected)
    for name, data in payload.items():
        replace_file(runtime/name, data)  # Replace only the managed copy, preserving the baseline's hard links.
    replace_file(contract_file, (json.dumps(contract | files, sort_keys=True)+'\n').encode())


def as_user(account, action):
    pid = os.fork()
    if pid == 0:
        try:
            os.setgroups([])
            os.setgid(account.pw_gid)
            os.setuid(account.pw_uid)
            action()
        except BaseException as error:
            print(error, file=sys.stderr, flush=True)
            os._exit(1)
        os._exit(0)
    if os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]):
        raise ValueError('Настройка остановлена. Повторите после проверки указанной ошибки.')


def migrate_service_database(settings, service, sql, expected, change=STAFF):
    directory = configured_data_dir(settings)
    as_user(service, lambda: migrate_db(directory, sql, expected, change))


def main(change):
    if os.geteuid() != 0:
        raise ValueError('Миграцию запускает администратор VPS.')
    os.umask(0o077)
    runtime = (DESK/'current').resolve(strict=True)
    if runtime.parent != DESK/'releases' or not runtime.name.startswith('managed-'):
        raise ValueError('Сначала нужно подключить штатный оператор публикации.')
    contract = PUBLISH/'contract.json'
    for item in (DESK, DESK/'releases', runtime, runtime/'drizzle', runtime/'drizzle/meta', runtime/'deploy', runtime/'deploy/reg-ru', PUBLISH, contract):
        info = item.lstat()
        if item.is_symlink() or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('Проверьте владельца и права '+str(item))
    service = pwd.getpwnam('okta-desk')
    publish_lock = PUBLISH/'web/.publish.lock'
    with open('/run/okta-desk-stage.lock', 'a') as stage_lock:
        fcntl.flock(stage_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        as_user(pwd.getpwnam('okta-upload'), lambda: os.close(os.open(publish_lock, os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)))
        with os.fdopen(os.open(publish_lock, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as lock:
            if not stat.S_ISREG(os.fstat(lock.fileno()).st_mode):
                raise ValueError('Неверный тип блокировки публикации.')
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            apply(runtime, contract, Path(__file__).resolve().parents[2],
                  lambda sql, expected: migrate_service_database(SETTINGS, service, sql, expected, change), change)
    print(change.ready + ' — копия базы проверена, можно публиковать веб-выпуск.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--schema', choices=MIGRATIONS, default='0032')
    options = parser.parse_args()
    try:
        main(MIGRATIONS[options.schema])
    except (OSError, ValueError, sqlite3.Error) as error:
        sys.exit(str(error))
