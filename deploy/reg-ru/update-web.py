"""Activate an approved web release on the existing Okta-Desk service."""
import argparse
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile

BASE = Path('/srv/okta-desk')
INCOMING = Path('/srv/okta-desk-upload/incoming/candidate.tar')
UNIT = 'okta-desk.service'


def digest(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def compatible(previous, incoming):
    # This operation switches the web release without running a DB or service migration.
    paths = {'deploy/reg-ru/okta-desk.service', 'deploy/reg-ru/server.mjs',
             'scripts/local-db.mjs', 'scripts/local-bucket.mjs', 'deploy/reg-ru/retention.mjs', 'dist/reg-ru/s3.mjs'}
    for tree in (previous, incoming):
        paths.update(p.relative_to(tree).as_posix() for p in (tree/'drizzle').rglob('*') if p.is_file())
    if any(not (previous/p).is_file() or not (incoming/p).is_file() or digest(previous/p) != digest(incoming/p)
           for p in paths):
        raise ValueError('Выпуск меняет службу или схему хранения. Нужна миграция для этой версии.')


def verify_release(slot, stage):
    stage['smoke']()
    version = json.loads((slot/'dist/client/desk-version.json').read_text())
    android = json.loads((slot/'android/release.json').read_text())
    for path in ('/desk-version.json', '/download/android/latest.apk'):
        conn = http.client.HTTPConnection('127.0.0.1', stage['PORT'], timeout=10)
        try:
            conn.request('GET', path, headers={'Host': stage['HOST']})
            response = conn.getresponse()
            if response.status != 200:
                raise ValueError(f'Проверка выпуска: HTTP {response.status} для {path}')
            if path.endswith('.json'):
                if json.loads(response.read(2048)) != version:
                    raise ValueError('Служба открыла другую версию сайта.')
            elif (response.getheader('Content-Type') != 'application/vnd.android.package-archive'
                  or response.getheader('Content-Length') != str(android['size'])
                  or hashlib.file_digest(response, 'sha256').hexdigest() != android['sha256']):
                raise ValueError('Скачанный APK отличается от проверенного выпуска.')
        finally:
            conn.close()


def activate(expected):
    current = BASE/'current'
    releases = BASE/'releases'
    previous = current.resolve(strict=True)
    if not current.is_symlink() or previous.parent != releases or not (BASE/'.okta-desk-stage-v1').is_file():
        raise ValueError('Действующая установка Okta-Desk не найдена.')
    stage = runpy.run_path(str(previous/'deploy/reg-ru/stage.py'))
    subprocess.run(['systemctl', 'is-active', '--quiet', UNIT], check=True)
    with tempfile.TemporaryDirectory(dir=BASE, prefix='web-update-') as tmp:
        work = Path(tmp)
        kit = work/'candidate.tar'
        with INCOMING.open('rb') as source, kit.open('xb') as target:
            if os.fstat(source.fileno()).st_size > 16*1024**2:
                raise ValueError('Комплект превышает лимит приёмника.')
            shutil.copyfileobj(source, target)
        if digest(kit) != expected:
            raise ValueError('Входящий комплект отличается от принятого выпуска.')
        source, release = stage['unpack'](kit, work)
        compatible(previous, source)
        slot = releases/release
        if slot.exists():
            if slot.is_symlink() or any(not (slot/p.relative_to(source)).is_file()
                    or digest(slot/p.relative_to(source)) != digest(p) for p in source.rglob('*') if p.is_file()):
                raise ValueError('Ранее размещённый выпуск отличается от комплекта.')
        else:
            source.rename(slot)
        if previous == slot:
            verify_release(slot, stage)
            return

        def switch(destination):
            link = work/'next'
            link.symlink_to(destination)
            os.replace(link, current)
            subprocess.run(['systemctl', 'restart', UNIT], check=True)

        try:
            switch(slot)
            verify_release(slot, stage)
        except BaseException:
            switch(previous)
            stage['smoke']()
            print('Предыдущая версия восстановлена и отвечает.', file=sys.stderr)
            raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sha256', help='SHA-256 комплекта из отчёта GitHub о доставке')
    args = parser.parse_args()
    if os.geteuid() != 0 or not re.fullmatch(r'[a-f0-9]{64}', args.sha256):
        sys.exit('Запустите от администратора с контрольной суммой выпуска.')
    os.umask(0o077)
    try:
        with open('/run/okta-desk-stage.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            activate(args.sha256)
        print('OKTA_DESK_WEB_READY — вход, защита рабочих данных и загрузка APK проверены.')
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
