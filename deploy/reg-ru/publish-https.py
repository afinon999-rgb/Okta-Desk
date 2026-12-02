"""Enable the dedicated Okta-Desk virtual host on Cream Chlorum (Ubuntu/nginx)."""
import fcntl
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import zipfile

HOST = 'desk.oktabrew.ru'
IP = '80.78.246.138'
HOST_KEY = 'SHA256:5/Io0NVDbJPr9xESeFv0XOt2D+xfpeYOCuAUpFVvhZg'
SIGNER = '8b811201cca6601855731f08d65c0ef71862368935beeaf41611f2b24446ea91'
ENABLED = Path('/etc/nginx/sites-enabled')
WEBROOT = Path('/var/lib/okta-desk-acme')
LINEAGE = Path('/etc/letsencrypt/live') / HOST
NEIGHBORS = ('oktabrew.ru', 'www.oktabrew.ru', 'cms.oktabrew.ru')


def fail(message):
    raise ValueError(message)


def template(name):
    archive = Path(sys.argv[0])
    if archive.suffix == '.zip':
        with zipfile.ZipFile(archive) as bundle:
            return bundle.read(name)
    return (Path(__file__).parent / name).read_bytes()


def managed_dir(path, create=False):
    if create and not path.exists():
        path.mkdir(mode=0o755)
        path.chmod(0o755)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        fail(f'Проверьте владельца и права каталога {path}.')


def local_request(host, port, path, tls=False):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=8)
    try:
        conn.connect()
        if tls:
            conn.sock = ssl.create_default_context().wrap_socket(conn.sock, server_hostname=host)
        conn.request('GET', path, headers={'Host': host, 'Accept-Encoding': 'identity'})
        result = conn.getresponse()
        return result.status, result.getheader('Location'), result.read(262144)
    finally:
        conn.close()


def sites_status():
    status = {}
    for host in NEIGHBORS:
        for port in (80, 443):
            code, location, body = local_request(host, port, '/', tls=port == 443)
            if not (200 <= code < 400):
                fail(f'До продолжения проверьте доступность {host} на порту {port}, HTTP {code}.')
            title = re.search(br'<title\b[^>]*>(.*?)</title>', body, flags=re.I | re.S)
            status[host, port] = (code, location, title[1].strip() if title else None)
    return status


def same_sites(baseline):
    if sites_status() != baseline:
        fail('Изменился ответ сайта кофейни или CMS.')


def nginx_reload():
    subprocess.run(['nginx', '-t'], check=True)
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True)


def wait_for(check):
    for attempt in range(12):
        try:
            check()
            return
        except (OSError, ValueError, http.client.HTTPException):
            if attempt == 11:
                raise
            time.sleep(0.4)


def activate(path, contents, verify, baseline):
    if path.exists() or path.is_symlink():
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 or path.read_bytes() != contents:
            fail(f'Файл {path} уже используется. Нужна проверка до изменения.')
        verify()
        same_sites(baseline)
        return
    fd, name = tempfile.mkstemp(dir=ENABLED, prefix='.okta-desk-')
    try:
        with os.fdopen(fd, 'wb') as out:
            out.write(contents)
            os.fchmod(out.fileno(), 0o644)
        os.link(name, path)
    finally:
        Path(name).unlink(missing_ok=True)
    try:
        nginx_reload()
        wait_for(verify)
        same_sites(baseline)
    except (Exception, KeyboardInterrupt):
        if path.is_symlink() or path.read_bytes() != contents:
            fail(f'Файл {path} успел измениться. Проверьте конфигурацию вручную.')
        path.unlink()
        nginx_reload()
        wait_for(lambda: same_sites(baseline))
        print(f'Выполнен откат нового файла {path.name}. Сайт кофейни и CMS сверены.')
        raise


def check_app(port=4186):
    tls = port == 443
    code, _, html = local_request(HOST, port, '/register', tls)
    if code != 200 or b'data-desk-email-only' not in html:
        fail('Страница регистрации Okta-Desk не прошла проверку.')
    for route in ('/api/state', '/api/install/android'):
        if local_request(HOST, port, route, tls)[0] != 401:
            fail(f'Проверьте запрет гостевого доступа к {route}.')
    code, _, data = local_request(HOST, port, '/.well-known/assetlinks.json', tls)
    if code != 200:
        fail('Файл связи Android с доменом недоступен.')
    for rule in json.loads(data):
        tgt = rule.get('target', {})
        if (tgt.get('namespace') == 'android_app' and tgt.get('package_name') == 'ru.oktabrew.desk'
                and 'delegate_permission/common.handle_all_urls' in rule.get('relation', [])
                and SIGNER in [v.lower().replace(':', '') for v in tgt.get('sha256_cert_fingerprints', [])]):
            return
    fail('Подпись привязки Android отличается от версии Okta-Desk.')


def check_lineage(required=False):
    # Never expand, shrink or replace a certificate covering another site.
    if not LINEAGE.exists() and not LINEAGE.is_symlink():
        if required:
            fail('Certbot завершил работу, но отдельный сертификат не найден.')
        return
    managed_dir(LINEAGE)
    san = subprocess.check_output(['openssl', 'x509', '-in', str(LINEAGE/'cert.pem'),
                                   '-noout', '-ext', 'subjectAltName'], text=True)
    if [s.strip() for s in ' '.join(san.splitlines()[1:]).split(',')] != ['DNS:' + HOST]:
        fail('Эта линия сертификатов уже используется другими именами.')


def check_config(http_path, tls_path):
    result = subprocess.run(['nginx', '-T'], check=True, capture_output=True, text=True).stdout
    active = re.sub(r'(?m)#.*$', '', result)
    if not re.search(r'(?:^|[;{}])\s*include\s+/etc/nginx/sites-enabled/\*\s*;', active):
        fail('Текущая конфигурация nginx использует другой каталог сайтов.')
    chunks = re.split(r'(?m)^# configuration file (.+):\s*$', result)
    for name, config in zip(chunks[1::2], chunks[2::2]):
        if Path(name) in (http_path, tls_path):
            continue
        for names in re.findall(r'(?:^|[;{}])\s*server_name\s+([^;]+);', re.sub(r'(?m)#.*$', '', config)):
            if HOST in [n.strip('"').strip("'").lower() for n in names.split()]:
                fail(f'В {name} уже настроен {HOST}. Требуется сверка владельцем.')


def connect():
    if os.geteuid() != 0:
        fail('Требуется вход администратора VPS.')
    machine = subprocess.check_output(['ssh-keygen','-E','sha256','-lf','/etc/ssh/ssh_host_ed25519_key.pub'], text=True).split()[1]
    if machine != HOST_KEY:
        fail('Открыт другой сервер.')
    for service in ('nginx', 'okta-desk.service'):
        subprocess.run(['systemctl', 'is-active', '--quiet', service], check=True)
    if not shutil.which('certbot'):
        fail('Не найден Certbot.')
    managed_dir(ENABLED)
    http_path = ENABLED/'zzzz-okta-desk-http.conf'
    tls_path = ENABLED/'zzzz-okta-desk-https.conf'
    check_config(http_path, tls_path)
    check_app()
    baseline = sites_status()
    check_lineage()
    web = WEBROOT/'.well-known'/'acme-challenge'
    for folder in (WEBROOT, WEBROOT/'.well-known', web):
        managed_dir(folder, create=True)
    with tempfile.NamedTemporaryFile(dir=web, prefix='okta-', delete=False) as fh:
        token = Path(fh.name)
        payload = secrets.token_hex(20).encode('ascii')
        fh.write(payload)
        os.fchmod(fh.fileno(), 0o644)
    try:
        def challenge():
            status, _, body = local_request(HOST, 80, '/.well-known/acme-challenge/' + token.name)
            if status != 200 or body != payload:
                fail('Маршрут HTTP для выдачи сертификата не прошёл проверку.')
        activate(http_path, template('nginx-http.conf.example'), challenge, baseline)
    finally:
        token.unlink(missing_ok=True)
    print('OKTA_DESK_HTTP_READY — HTTP-хост подготовлен, сайт кофейни и CMS отвечают.', flush=True)
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(HOST, 443, type=socket.SOCK_STREAM)}
    except socket.gaierror:
        addresses = set()
    if addresses != {IP}:
        print(f'OKTA_DESK_DNS_WAIT — VPS пока не видит единственный адрес {IP} для {HOST}. Повторите запуск после обновления DNS.')
        return
    # certonly/webroot uses the running nginx. The owner can answer any registration or ToS prompt in their SSH terminal.
    subprocess.run(['certbot','certonly','--config','/dev/null','--webroot','-w',str(WEBROOT),
                    '--cert-name',HOST,'-d',HOST,'--keep-until-expiring','--no-directory-hooks',
                    '--deploy-hook','/usr/sbin/nginx -t && /usr/bin/systemctl reload nginx'], check=True)
    check_lineage(required=True)
    activate(tls_path, template('nginx.conf.example'), lambda: check_app(443), baseline)
    print('OKTA_DESK_HTTPS_READY — сертификат, регистрация, гостевой доступ и привязка Android проверены на VPS.')


if __name__ == '__main__':
    try:
        os.environ['PATH'] = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
        os.umask(0o077)
        with open('/run/okta-desk-https.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
            connect()
    except (OSError, ValueError, http.client.HTTPException, subprocess.CalledProcessError) as exc:
        sys.exit(f'OKTA_DESK_HTTPS_CHECK — {exc}')
