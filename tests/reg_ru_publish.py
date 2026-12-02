"""Run only inside a disposable Ubuntu container with the four read-only inputs under /fixture."""
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import pwd
import secrets
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import types
import zipfile
import zipimport
from unittest.mock import patch

fixture = Path('/fixture')
if not Path('/.dockerenv').exists() or os.geteuid() or Path('/srv/okta-desk').exists():
    sys.exit('This test requires a fresh disposable container.')

def digest(data):
    return hashlib.sha256(data).hexdigest()

tool = fixture/'publisher.pyz'
sys.path.insert(0, str(tool))
publisher = types.ModuleType('publisher_under_test')
exec(zipimport.zipimporter(str(tool)).get_code('__main__'), publisher.__dict__)
stage = publisher.stage
run = subprocess.run
base = stage.BASE
account = stage.reserve_paths()
upload = publisher.UPLOAD
run(['useradd', '--system', '--user-group', '--no-create-home', '--home-dir', str(upload), '--shell', '/bin/sh', 'okta-upload'], check=True)
uploader = pwd.getpwnam('okta-upload')
(upload/'.ssh').mkdir(parents=True)
(upload/'.ssh/authorized_keys').write_text('fixture')
(upload/'incoming').mkdir(mode=0o700)
os.chown(upload/'incoming', uploader.pw_uid, uploader.pw_gid)
with zipfile.ZipFile(tool) as z:
    (upload/'receive').write_bytes(z.read('upload.original'))
host_key = Path('/etc/ssh/ssh_host_ed25519_key')
if not host_key.exists():
    run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(host_key)], check=True)
stage.HOST_KEY = subprocess.check_output(['ssh-keygen', '-lf', str(host_key)+'.pub'], text=True).split()[1]

with tempfile.TemporaryDirectory(dir=base) as temp:
    tree, release = stage.unpack(fixture/'baseline.tar', Path(temp))
    assert release == publisher.BASELINE
    original = base/'releases'/release
    tree.rename(original)
(base/'current').symlink_to(original)
node = base/'node'
node.write_bytes((fixture/'node').read_bytes())
node.chmod(0o755)
service_identity = dict(user=account.pw_uid, group=account.pw_gid, extra_groups=[])
data = stage.DATA/'live'
env = {**os.environ, 'OKTA_DATA_DIR':str(data), 'OKTA_PUBLIC_ORIGIN':'https://desk.oktabrew.ru',
       'TEAM_OWNER_EMAIL':'owner@fixture.test', 'PORT':str(stage.PORT)}
password = secrets.token_urlsafe(26)
run([node, original/'dist/reg-ru/fresh.mjs', data], env=env, input=password, text=True,
    stdout=subprocess.DEVNULL, check=True, **service_identity)
(data/'restore-complete').write_text('restored-fixture')
marker = data/'objects/fixture-invoice'
marker.parent.mkdir(exist_ok=True)
marker.write_bytes(b'saved-object')
cafe = Path('/var/www/coffee-fixture/index.html')
cafe.parent.mkdir(parents=True)
cafe.write_text('coffee-fixture')
unit = (original/'deploy/reg-ru/okta-desk.service').read_text().replace('/usr/bin/env node', str(node))
stage.UNIT.write_text(unit)
process = None
listener = None
enabled = False
inject_failure = True
restarts = 0

def start():
    global process, restarts
    if process and process.poll() is None:
        process.terminate()
        process.wait(timeout=12)
    current = base/'current'
    process = subprocess.Popen([node, current/'deploy/reg-ru/server.mjs'], cwd=current, env=env,
                               stdout=subprocess.DEVNULL, **service_identity)
    restarts += 1

def serve_restarts(sock):
    while True:
        connection, _ = sock.accept()
        with connection:
            start()
            connection.sendall(b'OKTA_DESK_RESTARTED\n')

def systemctl(argv, **kwargs):
    global listener, enabled, inject_failure
    if str(argv[0]) != '/usr/bin/systemctl':
        return run(argv, **kwargs)
    cmd = argv[1:]
    code = 0
    if cmd == ['enable', '--now', publisher.SOCKET_UNIT]:
        if inject_failure:
            inject_failure = False
            raise subprocess.CalledProcessError(1, argv)
        if listener is None:
            listener = socket.socket(socket.AF_UNIX)
            listener.bind(publisher.SOCKET)
            os.chown(publisher.SOCKET, uploader.pw_uid, uploader.pw_gid)
            os.chmod(publisher.SOCKET, 0o600)
            listener.listen(1)
            threading.Thread(target=serve_restarts, args=(listener,), daemon=True).start()
        enabled = True
    elif cmd == ['restart', publisher.SERVICE]:
        start()
    elif cmd == ['is-active', '--quiet', publisher.SERVICE]:
        assert process and process.poll() is None
    elif cmd == ['is-enabled', '--quiet', publisher.SOCKET_UNIT]:
        code = 0 if enabled else 1
    elif cmd == ['is-active', '--quiet', publisher.SOCKET_UNIT]:
        code = 0 if listener else 3
    elif cmd[0] not in ('daemon-reload', 'disable', 'stop', 'reset-failed'):
        raise AssertionError(cmd)
    if code and kwargs.get('check'):
        raise subprocess.CalledProcessError(code, argv)
    return subprocess.CompletedProcess(argv, code)

def call_receiver(command, payload=None, success=True):
    res = run(['/bin/sh', str(upload/'receive')], input=payload, capture_output=True,
              user=uploader.pw_uid, group=uploader.pw_gid, extra_groups=[],
              env={**os.environ, 'SSH_ORIGINAL_COMMAND':command}, cwd='/')
    if (res.returncode == 0) != success:
        raise AssertionError((command, res.returncode, res.stdout, res.stderr))
    return res.stdout.decode().strip()

def request(path, method='GET', body=None, cookie=None):
    conn = http.client.HTTPConnection('127.0.0.1', stage.PORT, timeout=7)
    headers = {'Host':stage.HOST, 'Origin':env['OKTA_PUBLIC_ORIGIN'], 'Content-Type':'application/json'}
    if cookie:
        headers['Cookie'] = cookie
    try:
        conn.request(method, path, body=body, headers=headers)
        response = conn.getresponse()
        return response.status, response.getheader('Set-Cookie'), response.read()
    finally:
        conn.close()

def component(archive, name, content):
    item = tarfile.TarInfo(name)
    item.size = len(content)
    archive.addfile(item, io.BytesIO(content))

def changed_kit(bundle, member, payload):
    with tarfile.open(fileobj=io.BytesIO(bundle)) as outer:
        files = {entry.name:outer.extractfile(entry).read() for entry in outer}
    server = next(n for n in files if n.endswith('.tar.gz'))
    packed = io.BytesIO()
    with tarfile.open(fileobj=io.BytesIO(files[server])) as src, tarfile.open(fileobj=packed, mode='w:gz') as dst:
        assert member in src.getnames()
        for entry in src:
            component(dst, entry.name, payload if entry.name == member else src.extractfile(entry).read())
    files[server] = packed.getvalue()
    files['SHA256SUMS.txt'] = ''.join(f'{digest(blob)}  {name}\n' for name, blob in files.items()
                                       if name != 'SHA256SUMS.txt').encode()
    outer = io.BytesIO()
    with tarfile.open(fileobj=outer, mode='w') as output:
        for name, blob in files.items():
            component(output, name, blob)
    return outer.getvalue()

def received(blob):
    checksum = digest(blob)
    assert call_receiver(checksum, blob) == checksum
    return checksum

try:
    start()
    stage.smoke()
    status, cookie, _ = request('/api/auth/login', 'POST', json.dumps({'email':env['TEAM_OWNER_EMAIL'], 'password':password}))
    assert status == 200 and cookie
    assert call_receiver('ready') == 'OKTA_DESK_READY'
    call_receiver('publish-ready', success=False)
    with patch.object(subprocess, 'run', systemctl):
        try:
            publisher.enable(tool)
        except subprocess.CalledProcessError:
            assert (base/'current').resolve() == original and listener is None and not enabled
            call_receiver('publish-ready', success=False)
        else:
            raise AssertionError('injected setup failure was ignored')
        publisher.enable(tool)
        publisher.enable(tool)
    run(['systemd-analyze', 'verify', str(stage.UNIT), str(publisher.UNITS/publisher.SOCKET_UNIT),
         str(publisher.UNITS/publisher.SERVICE_UNIT)], check=True)
    assert call_receiver('publish-ready') == 'OKTA_DESK_PUBLISH_READY web-v45'
    call_receiver('unknown', success=False)
    assert run(['test', '-r', str(data/'desk.sqlite')], user=uploader.pw_uid, group=uploader.pw_gid,
                   extra_groups=[]).returncode != 0
    bundle = (fixture/'candidate.tar').read_bytes()
    checksum = received(bundle)
    for command in ('publish 46 '+'0'*64, 'publish 47 '+checksum, 'publish 44 '+checksum):
        call_receiver(command, success=False)
    altered = changed_kit(bundle, 'deploy/reg-ru/retention.mjs', b'/* incompatible fixture */')
    before = restarts
    call_receiver('publish 46 '+received(altered), success=False)
    assert restarts == before
    broken = changed_kit(bundle, 'dist/client/desk-version.json', b'{"build":"unconfirmed-fixture"}')
    call_receiver('publish 46 '+received(broken), success=False)
    assert restarts == before+2
    assert publisher.active()[0] == publisher.active('verified')[0] and publisher.active()[1] == 45
    assert request('/api/state', cookie=cookie.split(';')[0])[0] == 200
    # A lost SSH connection between switching files and confirmation leaves a recoverable slot.
    pending = next(publisher.WEB.glob('web-46-*'))
    last_good = publisher.active('verified')[0]
    with tempfile.TemporaryDirectory(dir=publisher.WEB) as scratch:
        publisher.point(publisher.WEB/'current', pending, scratch)
    before = restarts
    call_receiver('publish 46 '+'0'*64, success=False)
    assert publisher.active()[0] == last_good and restarts == before+1
    assert received(bundle) == checksum
    assert call_receiver('publish 46 '+checksum) == 'OKTA_DESK_PUBLISHED web-v46 '+checksum
    before = restarts
    assert call_receiver('publish 46 '+checksum).endswith(checksum) and restarts == before
    assert call_receiver('publish-ready') == 'OKTA_DESK_PUBLISH_READY web-v46'
    call_receiver('publish 46 '+received(broken), success=False)
    assert restarts == before
    assert publisher.active()[0] == publisher.active('verified')[0]
    assert request('/api/state')[0] == 401 and request('/api/state', cookie=cookie.split(';')[0])[0] == 200
    assert digest(request('/download/android/latest.apk')[2]) == json.loads((original/'android/release.json').read_text())['sha256']
    assert marker.read_bytes() == b'saved-object' and cafe.read_text() == 'coffee-fixture'
    print('Passed: limited receiver, real Node and Unix identities, systemd unit validation, setup rollback,'
          ' retry, incompatible kit, bad health rollback, monotonic tags, guest APK and saved owner session.')
finally:
    if process and process.poll() is None:
        process.terminate()
        process.wait(timeout=12)
