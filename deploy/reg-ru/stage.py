"""Stage a verified private release of Okta-Desk on its existing REG.RU VPS."""
import argparse
import contextlib
from datetime import datetime, timezone
import fcntl
import getpass
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import platform
import pwd
import re
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import xml.etree.ElementTree as ET

BASE = Path('/srv/okta-desk')
DATA = Path('/var/lib/okta-desk')
CONFIG = Path('/etc/okta-desk')
UNIT = Path('/etc/systemd/system/okta-desk.service')
USER = 'okta-desk'
PORT = 4186
HOST = 'desk.oktabrew.ru'
HOST_KEY = 'SHA256:5/Io0NVDbJPr9xESeFv0XOt2D+xfpeYOCuAUpFVvhZg'
NODE_FILE = 'node-v24.22.3-linux-x64'
NODE_HASH = '4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb'
REG_S3_HOST = 's3.regru.cloud'


def fail(message):
    raise ValueError(message)


def fixed_marker(directory):
    return directory / '.okta-desk-stage-v1'


def new_dir(directory, mode, uid=0, gid=0):
    directory.mkdir(mode=mode)
    os.chown(directory, uid, gid)
    directory.chmod(mode)


def own_dir(directory, mode, uid, gid):
    if not directory.exists():
        new_dir(directory, mode, uid, gid)
        return
    s = directory.lstat()
    if not stat.S_ISDIR(s.st_mode) or (s.st_uid, s.st_gid, stat.S_IMODE(s.st_mode)) != (uid, gid, mode):
        fail(f'Проверьте владельца и права каталога {directory}.')


def inspect_server():
    memory = dict(re.findall(r'^(MemTotal|MemAvailable):\s+(\d+)', Path('/proc/meminfo').read_text(), re.M))
    free = shutil.disk_usage('/').free / 1024**3
    print(f'Корневой диск — свободно {free:.1f} ГиБ. ОЗУ — доступно {int(memory["MemAvailable"]) // 1024} из {int(memory["MemTotal"]) // 1024} МиБ. Нагрузка за 1 минуту {os.getloadavg()[0]:.2f}.')
    print('Работающие службы веб-сервера:', ', '.join(name for name in ('nginx', 'apache2', 'caddy')
          if subprocess.run(['systemctl','is-active','--quiet',name],check=False).returncode == 0) or 'см. конфигурацию VPS')
    return free


def reserve_paths():
    marker = fixed_marker(BASE)
    if BASE.exists():
        if BASE.is_symlink() or BASE.stat().st_uid != 0 or BASE.stat().st_mode & 0o022 or marker.is_symlink() or not marker.is_file() or marker.stat().st_uid != 0:
            fail('Каталог /srv/okta-desk уже используется. Нужна проверка владельца.')
    else:
        occupied = [str(p) for p in (DATA, CONFIG, UNIT) if p.exists() or p.is_symlink()]
        if subprocess.run(['getent','passwd',USER],stdout=subprocess.DEVNULL).returncode == 0 or subprocess.run(['getent','group',USER],stdout=subprocess.DEVNULL).returncode == 0:
            occupied.append(USER)
        if occupied:
            fail('Занято существующей установкой: '+', '.join(occupied))
        new_dir(BASE,0o755)
        marker.write_text('Owned by Okta-Desk staging\n')
    try:
        account = pwd.getpwnam(USER)
    except KeyError:
        subprocess.run(['useradd','--system','--user-group','--home-dir',str(DATA),'--no-create-home','--shell','/usr/sbin/nologin',USER],check=True)
        account = pwd.getpwnam(USER)
    if account.pw_uid == 0 or account.pw_dir != str(DATA) or account.pw_shell != '/usr/sbin/nologin':
        fail('Системная учётная запись отличается от настроек Okta-Desk.')
    os.chown(BASE, 0, account.pw_gid)
    BASE.chmod(0o750)
    own_dir(BASE/'releases',0o750,0,account.pw_gid)
    own_dir(CONFIG,0o700,0,0)
    own_dir(DATA,0o700,account.pw_uid,account.pw_gid)
    return account


def unpack(bundle, staging):
    # The operator pins the outer SHA-256 before running this program. Check both inner files as well.
    with tarfile.open(bundle,'r:') as outer:
        items = outer.getmembers()
        if len(items) != 3 or any(not m.isfile() or m.size > 16*1024**2 or '/' in m.name for m in items):
            fail('Неверный формат входящего комплекта.')
        names = {m.name for m in items}
        sums = outer.extractfile('SHA256SUMS.txt').read(1024).decode('ascii').splitlines()
        if (len(sums) != 2 or sum(bool(re.fullmatch(r'Okta-Desk-[0-9]+\.[0-9]+\.[0-9]+\.apk', n)) for n in names) != 1):
            fail('Неверный список контрольных сумм.')
        listed = set()
        for line in sums:
            digest, name = line.split('  ',1)
            if name in listed or name not in names or not re.fullmatch(r'[0-9a-f]{64}',digest):
                fail('Ошибка в списке контрольных сумм.')
            listed.add(name)
            content = outer.extractfile(name).read()
            if hashlib.sha256(content).hexdigest() != digest:
                fail('Нарушена контрольная сумма комплекта.')
            if re.fullmatch(r'Okta-Desk-REG-RU-web[1-9][0-9]*\.tar\.gz', name):
                kit = staging/'server.tgz'
                kit.write_bytes(content)
                release_id = digest
            elif not re.fullmatch(r'Okta-Desk-[0-9]+\.[0-9]+\.[0-9]+\.apk',name):
                fail('Посторонний файл в комплекте.')
        if listed | {'SHA256SUMS.txt'} != names or not (staging/'server.tgz').is_file():
            fail('Нет серверного архива.')
    root = staging/'app'
    root.mkdir(mode=0o755)
    with tarfile.open(kit,'r:gz') as archive:
        members = archive.getmembers()
        if len(members) > 1500 or sum(m.size for m in members) > 128*1024**2 or len({m.name for m in members}) != len(members):
            fail('Проверьте размер или перечень файлов выпуска.')
        for m in members:
            parts = PurePosixPath(m.name)
            if not m.isfile() or parts.is_absolute() or '..' in parts.parts or not parts.parts:
                fail('Архив содержит неподдерживаемый путь.')
            target = root / parts
            target.parent.mkdir(parents=True,exist_ok=True)
            with target.open('xb') as out:
                shutil.copyfileobj(archive.extractfile(m),out)
            target.chmod(0o644)
        for d in [root, *(f for f in root.rglob('*') if f.is_dir())]:
            d.chmod(0o755)
    for key in ['dist/server/index.js','dist/reg-ru/s3.mjs','dist/reg-ru/fresh.mjs','deploy/reg-ru/okta-desk.service','deploy/reg-ru/stage.py']:
        if not (root/key).is_file():
            fail('Неполный выпуск: '+key)
    return root, release_id


def runtime(folder):
    node = BASE/'node'
    stamp = BASE/'node.sha256'
    if node.exists():
        if node.is_symlink() or not stamp.is_file() or stamp.is_symlink() or node.stat().st_uid != 0 or node.stat().st_mode & 0o022:
            fail('Проверьте исполняемый файл Okta-Desk.')
        with node.open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest() != stamp.read_text().strip():
                fail('Контрольная сумма Node.js изменилась.')
        return node
    if platform.machine() != 'x86_64':
        fail('Для этой архитектуры требуется отдельная проверенная сборка Node.js.')
    url = 'https://nodejs.org/dist/v24.22.3/'+NODE_FILE+'.tar.xz'
    package = folder/'node.tar.xz'
    with urllib.request.urlopen(url,timeout=45) as stream, package.open('xb') as out:
        while chunk := stream.read(256*1024):
            if out.tell()+len(chunk)>80*1024**2:
                fail('Превышен размер архива Node.js.')
            out.write(chunk)
    with package.open('rb') as f:
        if hashlib.file_digest(f,'sha256').hexdigest() != NODE_HASH:
            fail('Архив Node.js не прошёл сверку с опубликованной контрольной суммой.')
    with tarfile.open(package,'r:xz') as tar:
        member = tar.getmember(NODE_FILE+'/bin/node')
        if not member.isfile():
            fail('В архиве отсутствует Node.js.')
        binary = folder/'node'
        with binary.open('xb') as out:
            shutil.copyfileobj(tar.extractfile(member),out)
    binary.chmod(0o755)
    with binary.open('rb') as f:
        digest = hashlib.file_digest(f,'sha256').hexdigest()
    (folder/'node.sha256').write_text(digest+'\n')
    os.replace(folder/'node.sha256',stamp)
    os.replace(binary,node)
    return node


def secure_setting(value):
    if any(ord(c)<32 or ord(c)==127 for c in value):
        fail('В настройке обнаружен управляющий символ.')
    return '"' + value.replace('\\','\\\\').replace('"','\\"').replace('$','\\$').replace('`','\\`') + '"'


def service_call(node, root, options, env, **kwargs):
    return subprocess.run(['/usr/sbin/runuser','-u',USER,'--',str(node),*options],cwd=root,
                          env={'PATH':'/usr/bin:/bin',**env},check=True,**kwargs)


def setup_schedule():
    # Only the operator supplies each URL. Preserve it if S3 is activated in a later session.
    file = CONFIG / 'schedule.json'
    stored = {}
    if file.exists():
        info = file.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o600:
            fail('Проверьте права файла настроек графика.')
        stored = json.loads(file.read_text())
    allowed = ('OKTA_OWNER_SCHEDULE_URL', 'OKTA_STAFF_SCHEDULE_URL')
    if not isinstance(stored, dict) or set(stored).difference(allowed):
        fail('Проверьте файл настроек графика.')
    settings = dict(stored)
    ids = set()
    for key in allowed:
        value = os.environ.get(key) or stored.get(key)
        if not value:
            continue
        match = re.fullmatch(r'https://docs\.google\.com/spreadsheets/d/([A-Za-z0-9_-]{12,180})/(?:edit|view|preview)(?:\?[A-Za-z0-9&%_=.~-]+)?', value)
        if not match or match[1] in ids:
            fail('Для сотрудников и владельца необходимы ссылки на две разные Google Таблицы.')
        if key in stored and stored[key] != value:
            fail('На сервере уже указана другая таблица. Проверьте ссылку в настройках графика.')
        ids.add(match[1])
        settings[key] = value
    if 'OKTA_STAFF_SCHEDULE_URL' in settings and 'OKTA_OWNER_SCHEDULE_URL' not in settings:
        fail('Сначала укажите исходную таблицу графика владельца.')
    if settings != stored:
        fd, temp = tempfile.mkstemp(dir=CONFIG)
        try:
            with os.fdopen(fd, 'w') as out:
                json.dump(settings, out)
            os.replace(temp, file)
        finally:
            Path(temp).unlink(missing_ok=True)
    return settings


def push_settings(node):
    program = """
const {privateKey} = require('node:crypto').generateKeyPairSync('ec', {namedCurve: 'P-256'});
const {x, y, d} = privateKey.export({format: 'jwk'});
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
console.log(publicKey.toString('base64url'));
console.log(d);
"""
    public, private = subprocess.check_output([node, '-e', program], cwd='/',
        env={'PATH': '/usr/bin:/bin'}, text=True).splitlines()
    if not re.fullmatch(r'B[A-Za-z0-9_-]{86}', public) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', private):
        fail('Не удалось подготовить подпись уведомлений.')
    return {'OKTA_PUSH_PUBLIC_KEY': public, 'OKTA_PUSH_PRIVATE_KEY': private}


def reg_metadata(bucket, region, operation, key, secret):
    # The staged VPS has Python's standard library. Sign only read-only bucket metadata on the REG endpoint.
    path = '/' + bucket
    query = operation + '='
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    day = stamp[:8]
    empty = hashlib.sha256(b'').hexdigest()
    headers = {'host': REG_S3_HOST, 'x-amz-content-sha256': empty, 'x-amz-date': stamp}
    names = ';'.join(headers)
    canonical_headers = ''.join(f'{name}:{value}\n' for name, value in headers.items())
    canonical = '\n'.join(('GET', path, query, canonical_headers, names, empty))
    scope = f'{day}/{region}/s3/aws4_request'
    message = '\n'.join(('AWS4-HMAC-SHA256', stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()))
    signing_key = ('AWS4' + secret).encode()
    for part in (day, region, 's3', 'aws4_request'):
        signing_key = hmac.digest(signing_key, part.encode(), 'sha256')
    signature = hmac.new(signing_key, message.encode(), 'sha256').hexdigest()
    headers['authorization'] = f'AWS4-HMAC-SHA256 Credential={key}/{scope}, SignedHeaders={names}, Signature={signature}'
    conn = http.client.HTTPSConnection(REG_S3_HOST, timeout=12)
    try:
        conn.request('GET', path + '?' + query, headers=headers)
        response = conn.getresponse()
        body = response.read(16385)
        root = None
        if len(body) <= 16384 and b'<!DOCTYPE' not in body.upper():
            with contextlib.suppress(ET.ParseError):
                root = ET.fromstring(body)
        return response.status, response.getheader('x-amz-bucket-region'), root
    finally:
        conn.close()


def reg_signing_region(bucket, key, secret):
    if not re.fullmatch(r'[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]', bucket) or '..' in bucket:
        fail('Проверьте название бакета S3.')
    if not key or not secret or not key.isascii() or any(c.isspace() or not c.isprintable() for c in key):
        fail('Введите обе части ключа пользователя S3.')
    secure_setting(secret)
    # us-east-1 is only the initial signing scope. Confirm the working scope with an authenticated request.
    region = 'us-east-1'
    for operation in ('versioning', 'location', 'versioning'):
        status, header, root = reg_metadata(bucket, region, operation, key, secret)
        tag = root.tag.rsplit('}', 1)[-1] if root is not None else ''
        if operation == 'versioning' and status == 200 and tag == 'VersioningConfiguration':
            return region
        hint = header
        if root is not None and tag == 'Error':
            hint = hint or root.findtext('{*}Region')
        if tag == 'LocationConstraint' and status == 200:
            hint = (root.text or '').strip() or header or 'us-east-1'
        if hint and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}', hint):
            region = hint
    fail(f'S3 не подтвердил параметры подключения (HTTP {status}). Проверьте ключи пользователя S3 и его право читать настройки бакета.')


def configure(node, root, schedule, reg_bucket=None):
    target = CONFIG/'runtime.env'
    if target.exists():
        if target.is_symlink() or target.stat().st_uid or stat.S_IMODE(target.stat().st_mode)!=0o600:
            fail('Проверьте права файла настроек.')
        return True
    print('Настройка закрытого S3. Введите данные из карточки хранилища. Их увидит только этот сервер.')
    endpoint = ('https://' + REG_S3_HOST if reg_bucket else
                input('HTTPS-адрес S3 (если бакета пока нет, нажмите Enter): ').strip().rstrip('/'))
    if not endpoint:
        print('OKTA_DESK_FILES_READY — для продолжения после подключения S3: python3 -I /srv/okta-desk/current/deploy/reg-ru/stage.py')
        return False
    if not endpoint.startswith('https://'):
        fail('Скопируйте HTTPS-адрес сервера S3 из карточки REG.RU.')
    if reg_bucket:
        print(f'Подключение к бакету {reg_bucket} на {REG_S3_HOST}.')
        bucket = reg_bucket
    else:
        region=input('Регион S3: ').strip()
        bucket=input('Название закрытого бакета: ').strip()
    key=getpass.getpass('Access Key ID (ввод скрыт): ').strip()
    secret=getpass.getpass('Secret Access Key (ввод скрыт): ').strip()
    if reg_bucket:
        region = reg_signing_region(bucket, key, secret)
        print(f'S3 подтвердил регион подписи {region}.')
    email=input('Ваша почта владельца Okta-Desk: ').strip().lower()
    env={'OKTA_DATA_DIR':str(DATA/'live'),'OKTA_PUBLIC_ORIGIN':'https://'+HOST,'PORT':str(PORT),'TEAM_OWNER_EMAIL':email,
         'OKTA_S3_ENDPOINT':endpoint,'OKTA_S3_REGION':region,'OKTA_S3_BUCKET':bucket,'OKTA_S3_ACCESS_KEY_ID':key,'OKTA_S3_SECRET_ACCESS_KEY':secret}
    if not all(env.values()):
        fail('Заполните все настройки.')
    for value in env.values():
        secure_setting(value)
    # Use the actual app storage checks before retaining any credential.
    service_call(node,root,['--input-type=module','-e',"import {s3Bucket} from './dist/reg-ru/s3.mjs'; await s3Bucket(process.env).verify();"],env)
    if not (DATA/'live'/'restore-complete').is_file():
        password=getpass.getpass('Пароль для входа владельца в Okta-Desk: ')
        if getpass.getpass('Повторите этот пароль: ')!=password:
            fail('Пароли не совпали.')
        service_call(node,root,['dist/reg-ru/fresh.mjs',str(DATA/'live')],{'TEAM_OWNER_EMAIL':email},input=password,text=True)
    else:
        import sqlite3
        with contextlib.closing(sqlite3.connect((DATA/'live'/'desk.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
            if not db.execute("SELECT 1 FROM local_accounts a JOIN settings s ON s.id='owner/'||a.member_id WHERE a.email=?",(email,)).fetchone():
                fail('Почта отличается от владельца уже подготовленной базы.')
    env.update(schedule)
    env.update(push_settings(node))
    fd,name=tempfile.mkstemp(dir=CONFIG)
    try:
        with os.fdopen(fd,'w') as out:
            for k,v in env.items():
                out.write(k+'='+secure_setting(v)+'\n')
        os.link(name,target)
    finally:
        Path(name).unlink(missing_ok=True)
    return True


def smoke():
    for _ in range(35):
        try:
            for path, expected in [('/register',200),('/api/state',401)]:
                conn=http.client.HTTPConnection('127.0.0.1',PORT,timeout=2)
                try:
                    conn.request('GET',path,headers={'Host':HOST})
                    response=conn.getresponse()
                    if response.status!=expected or path=='/register' and b'data-desk-email-only' not in response.read():
                        raise OSError('Ответ сервиса ещё не готов.')
                finally:
                    conn.close()
            return
        except OSError:
            time.sleep(1)
    fail('Служба не прошла локальную проверку. Выполните journalctl -u okta-desk -n 12.')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle',nargs='?',type=Path)
    parser.add_argument('--prepare-only',action='store_true')
    parser.add_argument('--reg-bucket', metavar='NAME', help='Подключить бакет REG.RU с проверкой региона подписи')
    args=parser.parse_args()
    if os.geteuid()!=0:
        fail('Откройте сеанс администратора этого VPS.')
    os.umask(0o077)
    actual=subprocess.check_output(['ssh-keygen','-E','sha256','-lf','/etc/ssh/ssh_host_ed25519_key.pub'],text=True).split()[1]
    if actual!=HOST_KEY:
        fail('Это другой сервер. Сверьте его открытый ключ с владельцем.')
    with open('/run/okta-desk-stage.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if inspect_server()<1:
            fail('Для закрытой установки нужно не менее 1 ГиБ свободного места.')
        active=subprocess.run(['systemctl','is-active','--quiet','okta-desk.service']).returncode==0
        if active:
            if not fixed_marker(BASE).is_file():
                fail('Служба с таким именем уже существует.')
            smoke()
            print('Закрытая служба уже запущена и отвечает.')
            return
        with socket.socket() as check_port:
            check_port.bind(('127.0.0.1',PORT))
        reserve_paths()
        schedule=setup_schedule()
        current = BASE/'current'
        with tempfile.TemporaryDirectory(dir=BASE,prefix='setup-') as tmp:
            staging=Path(tmp)
            if args.bundle:
                source,release=unpack(args.bundle,staging)
                slot=BASE/'releases'/release
                if not slot.exists():
                    source.rename(slot)
                if current.is_symlink() and current.resolve()!=slot:
                    fail('Уже подготовлена другая версия. Нужна сверка перед обновлением.')
                if not current.is_symlink():
                    current.symlink_to(slot)
            if not current.is_symlink() or current.resolve().parent!=BASE/'releases':
                fail('Сначала загрузите и проверьте комплект из GitHub.')
            node=runtime(staging)
        print('Проверенная сборка размещена в отдельном каталоге. Публичный адрес требует отдельной настройки.')
        if args.prepare_only:
            print('Когда закрытый бакет готов: python3 -I /srv/okta-desk/current/deploy/reg-ru/stage.py')
            return
        if not sys.stdin.isatty():
            fail('Откройте терминал для скрытого ввода данных S3.')
        if not configure(node,current,schedule,args.reg_bucket):
            return
        template=(current/'deploy/reg-ru/okta-desk.service').read_text()
        unit=template.replace('ExecStart=/usr/bin/env node ','ExecStart='+str(node)+' ')
        if template==unit:
            fail('Неизвестный шаблон службы.')
        if UNIT.is_symlink() or UNIT.exists() and UNIT.read_text()!=unit:
            fail('Существующий файл службы требует проверки.')
        if not UNIT.exists():
            with UNIT.open('x') as out:
                out.write(unit)
            UNIT.chmod(0o644)
        subprocess.run(['systemctl','daemon-reload'],check=True)
        subprocess.run(['systemctl','start','okta-desk.service'],check=True)
        smoke()
        subprocess.run(['systemctl','enable','okta-desk.service'],check=True)
        print('OKTA_DESK_STAGE_READY — вход и закрытая служба проверены на 127.0.0.1:4186.')
        print('Перед открытием сотрудникам проверьте настройки графика и уведомлений, DNS, TLS и адрес Android.')


if __name__=='__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
