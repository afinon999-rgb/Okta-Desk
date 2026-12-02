"""Install the scoped publisher once, or publish a checked web release as okta-upload."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile

import stage
import web_update

DESK = Path('/srv/okta-desk')
UPLOAD = Path('/srv/okta-desk-upload')
PUBLISH = Path('/srv/okta-desk-publish')
WEB = PUBLISH/'web'
SOCKET = '/run/okta-desk-publish-restart.sock'
UNITS = Path('/etc/systemd/system')
SOCKET_UNIT = 'okta-desk-publish-restart.socket'
SERVICE_UNIT = 'okta-desk-publish-restart@.service'
SERVICE = 'okta-desk.service'
ASSETS = ('dist/server/index.js', 'dist/client/desk-version.json', 'android/release.json', 'ios/release.json')
RUNTIME = ('deploy/reg-ru/okta-desk.service', 'deploy/reg-ru/server.mjs', 'deploy/reg-ru/retention.mjs',
           'dist/reg-ru/s3.mjs', 'scripts/local-bucket.mjs', 'scripts/local-db.mjs')
# The administrator starts from the first live release with a public installer and verified rollback.
BASELINE = '0b698bb9628cbe356f934f140712338d76d84241358d93133c3eb9cebe442435'
BASE_TAG = 45
LIMIT = 16*1024**2


def fail(message):
    raise ValueError(message)


def contract(tree):
    files = [tree/file for file in RUNTIME] + sorted(p for p in (tree/'drizzle').rglob('*') if p.is_file())
    return {p.relative_to(tree).as_posix(): web_update.digest(p) for p in files}


def save(path, data, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fchmod(out.fileno(), mode)
            os.fsync(out.fileno())
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def point(link, target, work):
    new = Path(work)/'next-link'
    new.symlink_to(target)
    os.replace(new, link)


def asset_slot(source, destination, user, group):
    destination.mkdir(mode=0o750)
    for name in ASSETS:
        file = destination/name
        file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source/name, file)
        file.chmod(0o640)
    # The one-time seed is created by root. Future slots inherit the shared read group from WEB.
    for path in [destination, *destination.rglob('*')]:
        if os.geteuid() == 0:
            os.chown(path, user, group)
        if path.is_dir():
            path.chmod(0o2750)


def restart():
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(85)
        connection.connect(SOCKET)
        with connection.makefile('rb') as reply:
            if reply.readline(96) != b'OKTA_DESK_RESTARTED\n':
                fail('Служба не подтвердила перезапуск.')


def verify(slot):
    web_update.verify_release(slot, vars(stage))


def active(name='current'):
    slot = (WEB/name).resolve(strict=True)
    match = re.fullmatch(r'web-([1-9][0-9]{0,8})-([0-9a-f]{64})', slot.name)
    if slot.parent != WEB or not match:
        fail('Не удалось определить текущий веб-выпуск.')
    return slot, int(match[1])


def publish(version, expected):
    if os.geteuid() != pwd.getpwnam('okta-upload').pw_uid:
        fail('Публикация выполняется от okta-upload.')
    with (WEB/'.publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        previous, previous_version = active('verified')
        with tempfile.TemporaryDirectory(dir=WEB, prefix='.publish-') as directory:
            work = Path(directory)
            if active()[0] != previous:
                # A disconnected publisher may have switched files before verifying the service.
                point(WEB/'current', previous, work)
                restart()
                verify(previous)
            if version < previous_version:
                fail('На сервере уже более новый выпуск.')
            bundle = work/'candidate.tar'
            fd = os.open(UPLOAD/'incoming/candidate.tar', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, 'rb') as source:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > LIMIT:
                    fail('Неверный тип или размер комплекта.')
                content = source.read(LIMIT+1)
            if len(content) != info.st_size or hashlib.sha256(content).hexdigest() != expected:
                fail('Получена другая контрольная сумма.')
            bundle.write_bytes(content)
            del content
            tree, kit = stage.unpack(bundle, work)
            with tarfile.open(bundle, 'r:') as outer:
                if f'Okta-Desk-REG-RU-web{version}.tar.gz' not in outer.getnames():
                    fail('Тег отличается от имени комплекта.')
                apk = json.loads((tree/'android/release.json').read_text())
                signed = outer.getmember(apk['file'])
                if (apk['size'] != signed.size or hashlib.file_digest(outer.extractfile(signed), 'sha256').hexdigest() != apk['sha256']
                        or apk['scan']['sha256'] != apk['sha256'] or apk['scan']['detections'] != 0):
                    fail('APK отличается от проверенного выпуска.')
            if contract(tree) != json.loads((PUBLISH/'contract.json').read_text()):
                fail('Этот выпуск требует миграции службы или базы.')
            slot = WEB/f'web-{version}-{kit}'
            if version == previous_version and slot != previous:
                fail('Под таким номером уже активирован другой выпуск.')
            if slot.exists():
                if slot.is_symlink() or any(web_update.digest(slot/n) != web_update.digest(tree/n) for n in ASSETS):
                    fail('Сохранённая версия отличается от выпуска.')
            else:
                asset_slot(tree, work/'files', -1, -1)
                (work/'files').rename(slot)
            if previous != slot:
                point(WEB/'current', slot, work)
                try:
                    restart()
                    verify(slot)
                except BaseException:
                    point(WEB/'current', previous, work)
                    restart()
                    verify(previous)
                    print('Предыдущая версия восстановлена.', file=sys.stderr)
                    raise
                point(WEB/'verified', slot, work)
            else:
                verify(slot)
            print(f'OKTA_DESK_PUBLISHED web-v{version} {expected}', flush=True)


def systemctl(*args):
    subprocess.run(['/usr/bin/systemctl', *args], check=True)


def owned_root(path):
    info = path.lstat()
    if info.st_uid != 0 or info.st_mode & 0o022 or path.is_symlink():
        fail(f'Проверьте владельца и права {path}.')


def enable(kit):
    if os.geteuid() != 0:
        fail('Подключение публикации требует однократного административного доступа.')
    fingerprint = subprocess.check_output(['ssh-keygen', '-E', 'sha256', '-lf', '/etc/ssh/ssh_host_ed25519_key.pub'], text=True).split()[1]
    if fingerprint != stage.HOST_KEY:
        fail('Другой сервер. Настройки не изменены.')
    upload = pwd.getpwnam('okta-upload')
    service_user = pwd.getpwnam('okta-desk')
    for p in (DESK, DESK/'releases', DESK/'.okta-desk-stage-v1', UPLOAD, UPLOAD/'.ssh/authorized_keys', UPLOAD/'receive'):
        owned_root(p)
    base = DESK/'releases'/BASELINE
    current = DESK/'current'
    runtime = DESK/'releases'/('managed-'+BASELINE)
    if not current.is_symlink() or current.resolve() not in (base, runtime):
        fail('Сначала проверьте текущую рабочую версию. Настройки не изменены.')
    with zipfile.ZipFile(kit) as files:
        before = files.read('upload.original')
        after = files.read('upload.managed')
        units = {UNITS/name:files.read(name) for name in (SOCKET_UNIT, SERVICE_UNIT)}
    receiver = UPLOAD/'receive'
    if receiver.read_bytes() not in (before, after):
        fail('Приёмник загрузки отличается от проверенного.')
    for file, data in units.items():
        if file.exists() or file.is_symlink():
            owned_root(file)
            if file.read_bytes() != data:
                fail(f'Другой файл службы {file}.')
    if PUBLISH.exists():
        owned_root(PUBLISH)
        if not (PUBLISH/'controller.pyz').is_file() or web_update.digest(PUBLISH/'controller.pyz') != web_update.digest(kit):
            fail('В каталоге публикации уже есть другая установка.')
    else:
        with tempfile.TemporaryDirectory(dir=PUBLISH.parent, prefix='.okta-publisher-') as temp:
            new = Path(temp)/'install'
            new.mkdir(mode=0o755)
            shutil.copyfile(kit, new/'controller.pyz')
            (new/'controller.pyz').chmod(0o644)
            save(new/'package.json', b'{"type":"module"}\n', 0o644)
            save(new/'contract.json', json.dumps(contract(base)).encode(), 0o644)
            web = new/'web'
            web.mkdir()
            os.chown(web, upload.pw_uid, service_user.pw_gid)
            web.chmod(0o2750)
            first = web/f'web-{BASE_TAG}-{BASELINE}'
            asset_slot(base, first, upload.pw_uid, service_user.pw_gid)
            (web/'current').symlink_to(first.name)
            (web/'verified').symlink_to(first.name)
            new.chmod(0o755)
            new.rename(PUBLISH)
    systemctl('is-active', '--quiet', SERVICE)
    for file, data in units.items():
        save(file, data, 0o644)
    systemctl('daemon-reload')
    with tempfile.TemporaryDirectory(dir=DESK/'releases', prefix='.publish-setup-') as temp:
        if not runtime.exists():
            # Preserve all root-operated programs in the original, verified release.
            clone = Path(temp)/'runtime'
            shutil.copytree(base, clone, copy_function=os.link)
            for name in ASSETS:
                target = clone/name
                target.unlink()
                target.symlink_to(WEB/'current'/name)
            clone.rename(runtime)
        owned_root(runtime)
        if any(not (runtime/name).is_symlink() or (runtime/name).readlink() != WEB/'current'/name for name in ASSETS):
            fail('Другой каталог рабочего сервиса.')
        switching = current.resolve() != runtime
        enabled = subprocess.run(['/usr/bin/systemctl', 'is-enabled', '--quiet', SOCKET_UNIT]).returncode == 0
        listening = subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', SOCKET_UNIT]).returncode == 0
        try:
            if switching:
                point(current, runtime, temp)
                systemctl('restart', SERVICE)
                verify(base)
            else:
                stage.smoke()
            systemctl('enable', '--now', SOCKET_UNIT)
            systemctl('is-active', '--quiet', SOCKET_UNIT)
            save(receiver, after, 0o644)
        except BaseException:
            if switching:
                point(current, base, temp)
                systemctl('reset-failed', SERVICE)
                systemctl('restart', SERVICE)
                verify(base)
            if not listening:
                systemctl('stop', SOCKET_UNIT)
            if not enabled:
                systemctl('disable', SOCKET_UNIT)
            raise
    print('OKTA_DESK_PUBLISH_READY', flush=True)


if __name__ == '__main__':
    os.umask(0o077)
    try:
        arg = sys.argv[1] if len(sys.argv) == 2 else ''
        if arg == 'enable':
            if os.geteuid() != 0:
                fail('Требуется административный вход.')
            with open('/run/okta-desk-stage.lock', 'a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                enable(Path(sys.argv[0]).resolve(strict=True))
        elif arg == 'publish-ready':
            if not Path(SOCKET).is_socket():
                fail('Публикация ещё не подключена.')
            slot, version = active('verified')
            print(f'OKTA_DESK_PUBLISH_READY web-v{version}', flush=True)
        elif match := re.fullmatch(r'publish ([1-9][0-9]{0,8}) ([0-9a-f]{64})', arg):
            publish(int(match[1]), match[2])
        else:
            fail('Неизвестная операция.')
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
