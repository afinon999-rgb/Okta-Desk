import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

test('HTTPS staging preserves existing sites and files and rolls back a failing addition', () => {
  const result = spawnSync('python3', ['-I', '-c', String.raw`
import runpy, tempfile
from pathlib import Path
from unittest.mock import Mock, patch

module = runpy.run_path('deploy/reg-ru/publish-https.py')
activate = module['activate']
def reject():
    raise ValueError('wrong route')
def raises(call):
    try: call()
    except ValueError: return
    raise AssertionError('expected refusal')

with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    cafe = folder / 'existing-cafe.conf'
    cafe.write_bytes(b'existing')
    candidate = folder / 'zzzz-okta-desk-https.conf'
    reload = Mock()
    with patch.dict(activate.__globals__, {'ENABLED':folder, 'nginx_reload':reload,
                    'same_sites':lambda baseline: None, 'wait_for':lambda action: action()}):
        raises(lambda:activate(candidate, b'new', reject, {}))
        assert not candidate.exists() and reload.call_count == 2
        assert cafe.read_bytes() == b'existing'
        candidate.symlink_to(cafe)
        raises(lambda:activate(candidate, b'new', lambda:None, {}))
        assert candidate.is_symlink() and cafe.read_bytes() == b'existing' and reload.call_count == 2
        candidate.unlink()
        activate(candidate, b'new', lambda:None, {})
        assert candidate.read_bytes() == b'new' and reload.call_count == 3
        raises(lambda:activate(candidate, b'different', lambda:None, {}))
        assert candidate.read_bytes() == b'new' and reload.call_count == 3
        assert not any(p.name.startswith('.okta') for p in folder.iterdir())

    dump = '# configuration file /etc/nginx/nginx.conf:\nhttp { include /etc/nginx/sites-enabled/*; }\n'
    for name, ok in [('desk.oktabrew.ru',False),('oktabrew.ru www.oktabrew.ru',True)]:
        text = dump + f'# configuration file /etc/nginx/sites-enabled/cafe:\nserver {{ listen 443 ssl; server_name {name}; }}\n'
        with patch('subprocess.run', return_value=Mock(stdout=text)):
            call = lambda:module['check_config'](folder/'http',folder/'tls')
            if ok: call()
            else: raises(call)
    lineage = folder / 'absent'
    check = module['check_lineage']
    with patch.dict(check.__globals__, {'LINEAGE':lineage}):
        check()
        raises(lambda:check(required=True))
    lineage.mkdir()
    with patch.dict(check.__globals__, {'LINEAGE':lineage,'managed_dir':lambda path:None}):
        with patch('subprocess.check_output',return_value='X509v3 Subject Alternative Name:\n    DNS:desk.oktabrew.ru, DNS:oktabrew.ru\n'):
            raises(check)
        with patch('subprocess.check_output',return_value='X509v3 Subject Alternative Name:\n    DNS:desk.oktabrew.ru\n'):
            check(required=True)
`], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
});
