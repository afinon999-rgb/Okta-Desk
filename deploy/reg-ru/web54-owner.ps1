# Okta-Desk web-v54. Run once in the Windows PowerShell session with the existing VPS administrator access.
# Expected output: OKTA_DESK_WEB54_LIVE. The script accepts only the staged and verified release below.
$ErrorActionPreference = 'Stop'
@'
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
cp -- /srv/okta-desk-upload/incoming/candidate.tar candidate.tar
printf '%s  candidate.tar\n' 'e3113d2cc78b42dd44dbd751e854efb0db18bedee1bbd5605f644558b59daa6e' | sha256sum --strict -c -
tar -xOf candidate.tar Okta-Desk-REG-RU-web54.tar.gz > reviewed.tar.gz
printf '%s  reviewed.tar.gz\n' '7010d9691428521b6cfcfae540ed80e4608cb67a446a98931e9155718e357c6a' | sha256sum --strict -c -
tar -xzf reviewed.tar.gz -- deploy/reg-ru/migrate-staff-desk.py deploy/reg-ru/nginx.conf.example deploy/reg-ru/publish-https.py dist/reg-ru/s3.mjs drizzle/0034_task_discussions.sql drizzle/0035_department_chats.sql drizzle/0036_poker_period_and_staff_feedback.sql drizzle/meta/0034_snapshot.json drizzle/meta/0035_snapshot.json drizzle/meta/0036_snapshot.json drizzle/meta/_journal.json
python3 -I - <<'OKTA_WEB54_OWNER'
# One-time owner maintenance for the approved web-v54 package on Cream Chlorum.
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import runpy
import sqlite3
import stat
import subprocess
import tempfile

receipt = 'e3113d2cc78b42dd44dbd751e854efb0db18bedee1bbd5605f644558b59daa6e'
web_build = '7ebe810be0ad591360afba33a99190d690b0ce1fb3bf96f70f493a8219ed4bf3'
apk_sha = '68d82d358fd664c1b8f792d17d336b680233808b0b91d85ff43c6b907704057f'
ops = runpy.run_path('deploy/reg-ru/migrate-staff-desk.py')
tls = runpy.run_path('deploy/reg-ru/publish-https.py')
stages = ('0034', '0035', '0036')
migrations = ops['MIGRATIONS']
contract_file = ops['PUBLISH']/'contract.json'
target = tls['ENABLED']/'zzzz-okta-desk-https.conf'
new_config = Path('deploy/reg-ru/nginx.conf.example').read_bytes()

def require(ok, message):
    if not ok:
        raise SystemExit(message)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def controller(command):
    return subprocess.check_output(['runuser', '-u', 'okta-upload', '--', 'env',
        'SSH_ORIGINAL_COMMAND='+command, '/bin/sh', '/srv/okta-desk-upload/receive'],
        stdin=subprocess.DEVNULL, text=True).strip()

def phase():
    journal = json.loads(contract_file.read_text())[ops['JOURNAL']]
    known = {migrations[s].files[ops['JOURNAL']]:s for s in ('0033', *stages)}
    require(journal in known, 'Unexpected managed SQLite migration journal. Existing data kept.')
    return known[journal]

def replace_config(data):
    # Hidden temporary name stays outside nginx's sites-enabled wildcard.
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix='.okta-web54-', delete=False) as handle:
        temp = Path(handle.name)
        try:
            handle.write(data)
            handle.flush()
            os.fchmod(handle.fileno(), stat.S_IMODE(target.stat().st_mode))
            os.fsync(handle.fileno())
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)

def public_version():
    code, _, data = tls['local_request'](tls['HOST'], 443, '/desk-version.json', True)
    require(code == 200, 'Cannot verify the TLS client version.')
    return json.loads(data)['build']

def ready():
    tls['check_app'](443)
    require(public_version() == web_build, 'The live client has a different hash.')
    code, _, apk = tls['local_request'](tls['HOST'], 443, '/download/android/latest.apk', True)
    require(code == 200 and sha(apk) == apk_sha, 'The Android download differs from web-v54.')

require(os.geteuid() == 0, 'Use the existing VPS administrator session.')
fp = subprocess.check_output(['ssh-keygen','-E','sha256','-lf','/etc/ssh/ssh_host_ed25519_key.pub'],text=True).split()[1]
require(fp == tls['HOST_KEY'], 'Different VPS host key.')
tls['managed_dir'](target.parent)
tls['check_config'](target.with_name('zzzz-okta-desk-http.conf'), target)
mode = target.lstat()
require(stat.S_ISREG(mode.st_mode) and mode.st_uid == 0 and not mode.st_mode & 0o022, 'Check the managed TLS file.')
before = target.read_bytes()
require(sha(new_config) == '67ca1c95e9d43a028fdb6682472cb4cc54e5c3c88bac35250fde625375ca001b', 'Different TLS release template.')
require(before == new_config or sha(before) == '2d4cf1cbee228e799210e70f6a28a0c950cf2f25f35ade37ca35eb7b3a597d61', 'The live dedicated TLS configuration was customized; preserve it and apply the upload location separately.')
state = controller('publish-ready')
require(state in ('OKTA_DESK_PUBLISH_READY web-v53','OKTA_DESK_PUBLISH_READY web-v54'), 'A different release is active.')
if state.endswith('web-v54'):
    require(before == new_config and phase() == '0036', 'Current web-v54 maintenance state requires review.')
    ready()
    print('OKTA_DESK_WEB54_LIVE')
    raise SystemExit(0)

require(public_version() == 'ba79820cb0cf69c48cf5c204960ba142af007d0abd351e9c45997457db7bf7a0', 'The working web-v53 client changed.')
tls['check_app'](443)
baseline = tls['sites_status']()
data = ops['configured_data_dir'](ops['SETTINGS'])
user = pwd.getpwnam('okta-desk')
journal = json.loads(Path(ops['JOURNAL']).read_bytes())['entries']

def check_space():
    database = data/'desk.sqlite'
    with sqlite3.connect(database.as_uri()+'?mode=ro', uri=True) as db:
        pages = db.execute('PRAGMA page_count').fetchone()[0]
        size = db.execute('PRAGMA page_size').fetchone()[0]
    missing = sum(not (data/'backups'/migrations[s].backup).exists() for s in stages)
    archive_dir = data/'backups' if (data/'backups').is_dir() else data
    volume = os.statvfs(archive_dir)
    require(volume.f_bavail * volume.f_frsize >= pages * size * missing, 'Insufficient existing disk space for the database backups.')

def check_backups():
    for step in stages:
        path = data/'backups'/migrations[step].backup
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
            raise ValueError('Check the protected SQLite backup '+step)
        expected = {entry['tag']+'.sql' for entry in journal if entry['idx'] < int(step)}
        with sqlite3.connect(path.as_uri()+'?mode=ro', uri=True) as db:
            if db.execute('PRAGMA quick_check').fetchall() != [('ok',)] or {r[0] for r in db.execute('SELECT name FROM _local_migrations')} != expected:
                raise ValueError('Backup integrity or migration history failed for '+step)

ops['as_user'](user, check_space)
for step in stages:
    if phase() < step:
        ops['main'](migrations[step])
require(phase() == '0036', 'Schema 0036 was not confirmed.')
ops['as_user'](user, check_backups)
print('OKTA_DESK_WEB54_THREE_BACKUPS_VERIFIED', flush=True)
if before != new_config:
    with open('/run/okta-desk-https.lock','a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(target.read_bytes() == before, 'TLS file changed during preparation.')
        replace_config(new_config)
        try:
            tls['nginx_reload']()
            tls['wait_for'](lambda: tls['check_app'](443))
            tls['same_sites'](baseline)
        except BaseException:
            if target.read_bytes() == new_config:
                replace_config(before)
                tls['nginx_reload']()
            raise
print('OKTA_DESK_WEB54_UPLOAD_ROUTE_READY', flush=True)
# Switch through the restricted release identity. The publisher manages service restart and rollback.
require(controller('publish 54 '+receipt) == 'OKTA_DESK_PUBLISHED web-v54 '+receipt, 'Check the publisher receipt and live version.')
ready()
tls['same_sites'](baseline)
print('OKTA_DESK_WEB54_LIVE', flush=True)
OKTA_WEB54_OWNER
'@ | ssh.exe -T -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 root@80.78.246.138 "tr -d '\r' | bash"
if ($LASTEXITCODE -ne 0) { throw 'web-v54 installation stopped. See the first error above.' }
