#!/usr/bin/env bash
# Root, non-TTY, foreground SSH session. No production mutations.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 ]] || { echo 'Root required' >&2; exit 1; }
for tool in python3 install systemd-run systemctl nginx curl sha256sum tar openssl flock stat; do command -v "$tool" >/dev/null; done
nginx_bin=$(command -v nginx)
[[ $(stat -c %u /etc/okta-desk/runtime.env) == 0 ]]
[[ $(stat -c %a /etc/okta-desk/runtime.env) == 600 ]]
# An advisory lock prevents two instances from competing for the dedicated ports.
exec 9>/run/okta-private-stand.lock
flock -n 9 || exit 1
python3 -I - <<'PY'
import socket
for port in (14186,14443):
 s=socket.socket();s.bind(('127.0.0.1',port));s.close()
PY
id="okta-private-$(openssl rand -hex 6)"
base=$(mktemp -d /srv/okta-desk-canary.XXXXXXXX)
chmod 755 "$base"
app="$base/app"
state="/var/lib/$id"
cleanup() {
 trap - EXIT HUP INT TERM PIPE
 systemctl stop "$id-tls.service" "$id.service" >/dev/null 2>&1 || true
 rm -rf -- "$base" "$state" "/var/lib/private/$id"
 systemctl stop "$id-janitor.timer" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM PIPE
# Register cleanup before staging files or copying any service configuration.
systemd-run --quiet --unit="$id-janitor" --on-active=31m \
 /bin/bash -c 'systemctl stop "$1-tls.service" "$1.service"; rm -rf -- "$2" "$3" "/var/lib/private/$1"' bash "$id" "$base" "$state"
node_source=/srv/okta-desk/node
node_stamp=/srv/okta-desk/node.sha256
for file in "$node_source" "$node_stamp"; do
 [[ -f $file && ! -L $file && $(stat -c %u "$file") == 0 ]]
 [[ $((8#$(stat -c %a "$file") & 8#022)) == 0 ]]
done
node_digest=$(<"$node_stamp")
[[ $node_digest =~ ^[a-f0-9]{64}$ ]]
node_bin="$base/node"
install -m 0755 "$node_source" "$node_bin"
printf '%s  %s\n' "$node_digest" "$node_bin" | sha256sum --check --status
"$node_bin" -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1);require("node:sqlite")' >/dev/null 2>&1
# All extraction is validated before writing; no symlinks, devices or traversal.
python3 -I - "$base" <<'PY'
import hashlib,io,pathlib,tarfile,sys
root=pathlib.Path(sys.argv[1]);src=pathlib.Path('/srv/okta-desk-upload/incoming/candidate.tar').read_bytes()
assert hashlib.sha256(src).hexdigest()=='a33a49fce904bcc986656814daf2049341a1a5fcf6aea5d6321d420db33e7ac7'
with tarfile.open(fileobj=io.BytesIO(src)) as t:
 entries=[m for m in t.getmembers() if m.name=='Okta-Desk-REG-RU-web116.tar.gz']
 assert len(entries)==1 and entries[0].isfile()
 kit=t.extractfile(entries[0]).read()
assert hashlib.sha256(kit).hexdigest()=='5e5cfbaf3962746c58d30807313d792a638d901763a61efc81f6cab8291ad7fe'
app=root/'app';app.mkdir(mode=0o755)
with tarfile.open(fileobj=io.BytesIO(kit),mode='r:gz') as t:
 seen=set()
 for m in t.getmembers():
  p=pathlib.PurePosixPath(m.name)
  assert not p.is_absolute() and '..' not in p.parts and (m.isfile() or m.isdir()) and m.name not in seen
  seen.add(m.name)
 t.extractall(app,filter='data')
# Exact verified worker implements process.env FCM fallback. No source patches.
assert b'globalThis.process?.env?.OKTA_FIREBASE_MESSAGING' in (app/'dist/server/index.js').read_bytes()
# Copy only the named single-line systemd assignment. Never source runtime.env.
lines=pathlib.Path('/etc/okta-desk/runtime.env').read_text().splitlines()
selected=[x for x in lines if x.startswith('OKTA_FIREBASE_MESSAGING=')]
assert len(selected)==1 and selected[0].strip()!='OKTA_FIREBASE_MESSAGING='
p=root/'firebase.env';p.write_text(selected[0]+'\n');p.chmod(0o600)
PY
chmod -R a+rX "$app"
recipient="stand-peer-$(openssl rand -hex 8)@example.invalid"
owner="stand-$(openssl rand -hex 8)@example.invalid"
password=$(openssl rand -hex 24)
# Generate entirely new Web Push keys, without reading any production VAPID settings.
"$node_bin" --input-type=module - > "$base/vapid.env" <<'JS'
import {createECDH} from 'node:crypto';
const key=createECDH('prime256v1');key.generateKeys();
console.log('OKTA_PUSH_PUBLIC_KEY='+key.getPublicKey().toString('base64url'));
console.log('OKTA_PUSH_PRIVATE_KEY='+key.getPrivateKey().toString('base64url'));
JS
cat > "$base/stand.env" <<EOF
OKTA_PUBLIC_ORIGIN=https://desk.oktabrew.ru
PORT=14186
OKTA_DATA_DIR=$state/data
TEAM_OWNER_EMAIL=$owner
STAND_PASSWORD=$password
STAND_PEER_EMAIL=$recipient
STAND_NODE=$node_bin
EOF
cat "$base/firebase.env" "$base/vapid.env" >> "$base/stand.env"
rm -- "$base/firebase.env" "$base/vapid.env"
cat > "$base/start.sh" <<'SH'
#!/bin/bash
set -euo pipefail
umask 077
printf '%s\n' "$STAND_PASSWORD" | "$STAND_NODE" dist/reg-ru/fresh.mjs "$OKTA_DATA_DIR"
"$STAND_NODE" --input-type=module - <<'JS'
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
const db=new DatabaseSync(process.env.OKTA_DATA_DIR+'/desk.sqlite');
db.exec('PRAGMA foreign_keys=ON; BEGIN');
const id='mail:'+randomUUID(),email=process.env.STAND_PEER_EMAIL;
const owner=db.prepare('SELECT password_hash FROM local_accounts WHERE email=?').get(process.env.TEAM_OWNER_EMAIL);
db.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format,dual_access,role_confirmed) VALUES(?,'Стенд адресат','manager',?,'brew','brew',1,1)").run(id,Date.now());
db.prepare("INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status) VALUES(?,?,'','','','approved')").run(id,email);
db.prepare('INSERT INTO local_accounts(member_id,email,password_hash) VALUES(?,?,?)').run(id,email,owner.password_hash);
if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Synthetic peer FK check');
db.exec('COMMIT');db.close();
JS
unset STAND_PASSWORD
# fresh.mjs exclusively created and seeded THIS new database. This marker is
# only a storage selector in server.mjs: 'fresh' forces production S3 settings.
# A non-fresh, non-S3 fixture uses the штатный localBucket implementation.
printf 'synthetic-local\n' > "$OKTA_DATA_DIR/restore-complete"
exec "$STAND_NODE" deploy/reg-ru/server.mjs
SH
chmod 755 "$base/start.sh"
# Independent nginx process: never loads /etc/nginx/nginx.conf or reloads nginx.
cat > "$base/nginx.conf" <<EOF
pid $base/nginx.pid;
error_log stderr crit;
worker_processes 1;
events { worker_connections 64; }
http {
 access_log off;
 client_body_temp_path $base/client-body;
 proxy_temp_path $base/proxy-temp;
 server {
  listen 127.0.0.1:14443 ssl;
  server_name desk.oktabrew.ru;
  ssl_certificate /etc/letsencrypt/live/desk.oktabrew.ru/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/desk.oktabrew.ru/privkey.pem;
  client_max_body_size 96m;
  location / {
   proxy_pass http://127.0.0.1:14186;
   proxy_set_header Host \$host;
   proxy_set_header X-Okta-Proxy-IP \$remote_addr;
   proxy_http_version 1.1;
   proxy_set_header Connection "";
   proxy_buffering off;
   proxy_read_timeout 120s;
  }
 }
}
EOF
mkdir "$base/client-body" "$base/proxy-temp"
chmod 733 "$base/client-body" "$base/proxy-temp"
nginx -t -q -c "$base/nginx.conf" -p "$base" >/dev/null 2>&1
systemd-run --quiet --unit="$id" --property=Type=exec \
 --property=DynamicUser=yes --property="StateDirectory=$id" --property=StateDirectoryMode=0700 \
 --property="WorkingDirectory=$app" --property="EnvironmentFile=$base/stand.env" \
 --property=ProtectSystem=strict --property=ProtectHome=yes \
 --property="InaccessiblePaths=-/srv/okta-desk -/var/lib/okta-desk -/etc/okta-desk" --property=PrivateTmp=yes \
 --property=NoNewPrivileges=yes --property=RestrictSUIDSGID=yes --property=PrivateDevices=yes \
 --property=ProtectKernelTunables=yes --property=ProtectControlGroups=yes \
 --property='RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6' \
 --property=UMask=0077 --property=RuntimeMaxSec=1800 --property=MemoryMax=640M \
 --property=TasksMax=128 --property=TimeoutStopSec=15 --property=KillMode=control-group \
 --property=StandardOutput=null --property=StandardError=null \
 /bin/bash "$base/start.sh"
systemd-run --quiet --unit="$id-tls" --property=Type=exec \
 --property=RuntimeMaxSec=1800 --property=TimeoutStopSec=10 \
 --property=NoNewPrivileges=yes --property=ProtectHome=yes --property=PrivateTmp=yes \
 --property=StandardOutput=null --property=StandardError=null \
 "$nginx_bin" -c "$base/nginx.conf" -p "$base" -g 'daemon off;'
python3 -I - "$base" <<'PY'
import json,time,urllib.request,ssl,sys
ctx=ssl.create_default_context()
def get(path,host='desk.oktabrew.ru'):
 r=urllib.request.Request('http://127.0.0.1:14186'+path,headers={'Host':host})
 try:
  with urllib.request.urlopen(r,timeout=3) as res:return res.status,res.read()
 except urllib.error.HTTPError as e:return e.code,e.read()
for _ in range(45):
 try:
  assert get('/register')[0]==200
  break
 except Exception:time.sleep(1)
else:raise SystemExit('Private stand startup failed')
assert b'data-desk-email-only' in get('/register')[1]
assert get('/api/state')[0]==401
assert get('/',host='invalid.example')[0]==400
# Real synthetic authentication and DB read prove the API, not only assets.
settings=dict(line.split('=',1) for line in __import__('pathlib').Path(sys.argv[1],'stand.env').read_text().splitlines())
body=json.dumps({'email':settings['TEAM_OWNER_EMAIL'],'password':settings['STAND_PASSWORD']}).encode()
request=urllib.request.Request('http://127.0.0.1:14186/api/auth/login',data=body,headers={'Host':'desk.oktabrew.ru','Origin':'https://desk.oktabrew.ru','Content-Type':'application/json'})
with urllib.request.urlopen(request,timeout=10) as response:
 assert response.status==200 and json.load(response)['ok']
 cookie=response.headers['Set-Cookie'].split(';',1)[0]
request=urllib.request.Request('http://127.0.0.1:14186/api/state',headers={'Host':'desk.oktabrew.ru','Cookie':cookie})
with urllib.request.urlopen(request,timeout=10) as response:
 assert response.status==200
 json.load(response)
# Validates actual FCM runtime parsing without sending a notification.
request=urllib.request.Request('http://127.0.0.1:14186/api/push/android',data=b'{"mode":"status"}',headers={'Host':'desk.oktabrew.ru','Origin':'https://desk.oktabrew.ru','Cookie':cookie,'Content-Type':'application/json'})
with urllib.request.urlopen(request,timeout=10) as response:
 assert response.status==200 and json.load(response)['enabled'] is False
assert json.loads(get('/desk-version.json')[1])['build']=='111c67cb0efb353178c4c847d56eeb3418d32c2b32e99c50b65a56f46ce39180'
request=urllib.request.Request('http://127.0.0.1:14186/api/auth/logout',data=b'{}',headers={'Host':'desk.oktabrew.ru','Origin':'https://desk.oktabrew.ru','Cookie':cookie,'Content-Type':'application/json'})
with urllib.request.urlopen(request,timeout=10) as response:
 assert response.status==200 and json.load(response)['ok']
request=urllib.request.Request('http://127.0.0.1:14186/api/state',headers={'Host':'desk.oktabrew.ru','Cookie':cookie})
try:urllib.request.urlopen(request,timeout=10);raise AssertionError('Logout failed')
except urllib.error.HTTPError as error:assert error.code==401
# Production read-only public descriptor; never opens production database.
with urllib.request.urlopen('https://desk.oktabrew.ru/desk-version.json',timeout=15,context=ctx) as r:
 assert json.load(r)['build']=='fefe2cb0169008fb16faca7d8efb3bf899792f654a19ae7ab25f287767474249'
PY
# Validate actual TLS listener and real certificate for the hardcoded APK host.
[[ $(curl -fsS --max-time 15 --noproxy '*' --connect-to desk.oktabrew.ru:443:127.0.0.1:14443 https://desk.oktabrew.ru/desk-version.json) == '{"build":"111c67cb0efb353178c4c847d56eeb3418d32c2b32e99c50b65a56f46ce39180"}' ]]
printf "\$StandEmail = '%s'\n\$StandPassword = '%s'\n" "$owner" "$password"
printf "\$StandPeerEmail = '%s'\n\$StandPeerPassword = '%s'\n" "$recipient" "$password"
unset password
printf 'OKTA_DESK_PRIVATE_STAND_READY\n'
# Foreground ownership: -T SSH remains attached until Ctrl+C or the 30m limit.
# Heartbeats contain no data; a broken stdout pipe triggers cleanup.
end=$((SECONDS+1740))
while (( SECONDS < end )); do
 systemctl is-active --quiet "$id.service" || exit 1
 systemctl is-active --quiet "$id-tls.service" || exit 1
 printf '\n'
 sleep 10 & wait $!
done
