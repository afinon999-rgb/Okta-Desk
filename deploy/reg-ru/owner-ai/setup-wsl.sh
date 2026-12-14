#!/bin/bash
# Run in a NEW WSL distribution containing no personal files. No server credentials.
set -euo pipefail
[[ $EUID == 0 ]] || { echo 'Run with sudo'; exit 1; }
command -v node >/dev/null
command -v codex >/dev/null
apt-get update
apt-get install -y git acl sudo
getent group okta-ai-work >/dev/null || groupadd okta-ai-work
for user in okta-controller okta-codex; do
  id "$user" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$user"
  usermod -a -G okta-ai-work "$user"
  chmod 0700 "/home/$user"
done
install -d -o okta-controller -g okta-controller -m 0700 /var/lib/okta-controller
install -d -o okta-controller -g okta-ai-work -m 2770 /var/lib/okta-ai-work
setfacl -m g:okta-ai-work:rwx,d:g:okta-ai-work:rwx /var/lib/okta-ai-work
codex_path=$(command -v codex)
[[ $codex_path == /usr/local/bin/codex ]] || { echo 'Install trusted Codex at /usr/local/bin/codex first'; exit 1; }
cat >/usr/local/bin/okta-codex <<'WRAPPER'
#!/bin/sh
[ "$#" -eq 3 ] && [ "$1" = app-server ] && [ "$2" = --listen ] && [ "$3" = stdio:// ] || exit 64
exec sudo -n -u okta-codex /usr/bin/env HOME=/home/okta-codex CODEX_HOME=/home/okta-codex/.codex /usr/local/bin/codex app-server --listen stdio://
WRAPPER
chmod 0755 /usr/local/bin/okta-codex
printf '%s\n' 'okta-controller ALL=(okta-codex) NOPASSWD: /usr/bin/env HOME=/home/okta-codex CODEX_HOME=/home/okta-codex/.codex /usr/local/bin/codex app-server --listen stdio\:// ' >/etc/sudoers.d/okta-owner-ai
chmod 0440 /etc/sudoers.d/okta-owner-ai
visudo -cf /etc/sudoers.d/okta-owner-ai
printf '%s\n' 'Authorize ChatGPT Pro in the next step. Never copy server passwords.'
# Authorize the dedicated Codex identity before installing the isolated profiles.
sudo -iu okta-codex /usr/local/bin/codex login
install -d -o okta-codex -g okta-codex -m 0700 /home/okta-codex/.codex
cat >/home/okta-codex/.codex/config.toml <<'CONFIG'
default_permissions = "okta-read"
forced_login_method = "chatgpt"
[permissions.okta-read.filesystem]
":minimal" = "read"
"/home/okta-codex/.codex" = "deny"
"/mnt" = "deny"
[permissions.okta-read.filesystem.":workspace_roots"]
"." = "read"
".git" = "read"
".codex" = "deny"
[permissions.okta-read.network]
enabled = false
[permissions.okta-write.filesystem]
":minimal" = "read"
"/home/okta-codex/.codex" = "deny"
"/mnt" = "deny"
[permissions.okta-write.filesystem.":workspace_roots"]
"." = "write"
".git" = "read"
".codex" = "deny"
[permissions.okta-write.network]
enabled = false
CONFIG
chown okta-codex:okta-codex /home/okta-codex/.codex/config.toml
chmod 0600 /home/okta-codex/.codex/config.toml
chown okta-codex:okta-codex /home/okta-codex /home/okta-codex/.codex
chmod 0700 /home/okta-codex /home/okta-codex/.codex
python3 - <<'PY'
import json, select, subprocess
command = ['sudo', '-n', '-u', 'okta-codex', '/usr/bin/env', 'HOME=/home/okta-codex', 'CODEX_HOME=/home/okta-codex/.codex', '/usr/local/bin/codex', 'app-server', '--listen', 'stdio://']
process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
def call(identifier, method, params):
    process.stdin.write(json.dumps({'id': identifier, 'method': method, 'params': params}) + '\n')
    process.stdin.flush()
    while True:
        if not select.select([process.stdout], [], [], 20)[0]:
            raise RuntimeError('Codex configuration check timed out')
        line = process.stdout.readline()
        if not line:
            raise RuntimeError('Codex configuration check failed')
        result = json.loads(line)
        if result.get('id') == identifier:
            if 'error' in result:
                raise RuntimeError('Codex rejected isolation configuration')
            return result['result']
try:
    call(1, 'initialize', {'clientInfo': {'name':'okta-setup', 'version':'1.0'}, 'capabilities': {'experimentalApi':True}})
    profiles = call(2, 'permissionProfile/list', {})['data']
    if not all(any(p['id'] == name and p['allowed'] for p in profiles) for name in ['okta-read','okta-write']):
        raise RuntimeError('Required Codex permission profiles unavailable')
    print('Codex isolation profiles verified. No task executed.')
finally:
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
PY
