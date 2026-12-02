import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createECDH} from 'node:crypto';

test('operator staging validates both inner files, refuses archive traversal and quotes systemd values',()=>{
  const run=spawnSync('python3',['-c',String.raw`
import hashlib, io, os, runpy, tarfile, tempfile
from pathlib import Path
s=runpy.run_path('deploy/reg-ru/stage.py')
assert s['secure_setting']('a"b\\c')=='"a\\"b\\\\c"'
try: s['secure_setting']('key\nPORT=555')
except ValueError: pass
else: raise AssertionError('multiline environment')
def tar(items,mode):
    buf=io.BytesIO()
    with tarfile.open(fileobj=buf,mode=mode) as f:
        for name,body in items:
            member=tarfile.TarInfo(name)
            member.size=len(body)
            f.addfile(member,io.BytesIO(body))
    return buf.getvalue()
def outer(files,wrong=False):
    apk,kit='Okta-Desk-1.7.1.apk','Okta-Desk-REG-RU-web43.tar.gz'
    items=[(apk,b'apk'),(kit,tar(files,'w:gz'))]
    sums=''.join(hashlib.sha256(v).hexdigest()+'  '+k+'\n' for k,v in items)
    if wrong: items[0]=(apk,b'changed')
    return tar([('SHA256SUMS.txt',sums.encode()),*items],'w:')
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp); files=[(k,b'demo') for k in ('dist/server/index.js','dist/reg-ru/s3.mjs','dist/reg-ru/fresh.mjs','deploy/reg-ru/okta-desk.service','deploy/reg-ru/stage.py')]
    for i,(bundle,expected) in enumerate([(outer(files),True),(outer(files,True),False),(outer([*files,('../unexpected',b'x')]),False)]):
        work=root/str(i); work.mkdir(); bundle_path=work/'outer.tar'; bundle_path.write_bytes(bundle)
        try:
            app,release=s['unpack'](bundle_path,work)
        except ValueError:
            assert not expected
        else:
            assert expected and len(release)==64 and (app/'dist/server/index.js').read_bytes()==b'demo'
        assert not (work/'unexpected').exists()
`],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});

test('fresh VPS Web Push signing keys agree and staff cannot receive the original sheet link',()=>{
  const run=spawnSync('python3',['-c',String.raw`
import json, os, runpy, shutil, tempfile
from pathlib import Path
from unittest.mock import patch
s=runpy.run_path('deploy/reg-ru/stage.py')
schedule=s['setup_schedule']
with tempfile.TemporaryDirectory() as folder, patch.dict(schedule.__globals__,{'CONFIG':Path(folder)}):
    url='https://docs.google.com/spreadsheets/d/example-source-id/edit'
    with patch.dict(os.environ,{'OKTA_OWNER_SCHEDULE_URL':url,'OKTA_STAFF_SCHEDULE_URL':url},clear=True):
        try: schedule()
        except ValueError: pass
        else: raise AssertionError('Staff link exposed the original')
        assert not (Path(folder)/'schedule.json').exists()
    with patch.dict(os.environ,{'OKTA_OWNER_SCHEDULE_URL':url},clear=True):
        assert schedule()=={'OKTA_OWNER_SCHEDULE_URL':url}
        file=Path(folder)/'schedule.json'
        assert file.stat().st_mode & 0o777==0o600
        assert json.loads(file.read_text())=={'OKTA_OWNER_SCHEDULE_URL':url}
print(json.dumps(s['push_settings'](shutil.which('node'))))
`],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  const keys=JSON.parse(run.stdout);
  const key=createECDH('prime256v1');
  key.setPrivateKey(Buffer.from(keys.OKTA_PUSH_PRIVATE_KEY,'base64url'));
  assert.equal(key.getPublicKey().toString('base64url'),keys.OKTA_PUSH_PUBLIC_KEY);
});

test('REG bucket metadata uses a verified S3 signature and accepts a region only after a signed versioning read',()=>{
  const run=spawnSync('python3',['-I','-c',String.raw`
import http.client, runpy
from datetime import datetime, timezone
from unittest.mock import Mock, patch
from xml.etree.ElementTree import fromstring
s=runpy.run_path('deploy/reg-ru/stage.py')
get=s['reg_metadata']; find=s['reg_signing_region']
reply=Mock(status=200)
reply.read.return_value=b'<VersioningConfiguration xmlns="https://s3.amazonaws.com/doc/2006-03-01/"/>'
reply.getheader.return_value=None
conn=Mock(); conn.getresponse.return_value=reply
clock=Mock(); clock.now.return_value=datetime(2026,11,28,6,tzinfo=timezone.utc)
with patch.object(http.client, 'HTTPSConnection', return_value=conn) as https, patch.dict(get.__globals__,{'datetime':clock}):
    assert find('oktadesk','EXAMPLEID','dummy-test-secret')=='us-east-1'
    https.assert_called_once_with('s3.regru.cloud',timeout=12)
    assert conn.request.call_args.args==('GET','/oktadesk?versioning=')
    headers=conn.request.call_args.kwargs['headers']
    # Independent, fixed botocore S3SigV4Auth vector for the public example credentials above.
    assert headers['authorization'].endswith('Signature=8b586b440b61c4cf7db4e166d649b270158d8f95a8540a873dccd37f8ab95370')
    conn.close.assert_called_once()
source=fromstring('<LocationConstraint xmlns="urn:s3">example-region</LocationConstraint>')
ok=fromstring('<VersioningConfiguration/>'); deny=fromstring('<Error><Code>AccessDenied</Code></Error>')
wrong=fromstring('<Error xmlns="urn:s3"><Region>example-region</Region></Error>')
for responses in (
    [(400,None,wrong),(403,None,deny),(200,None,ok)],
    [(403,None,deny),(200,None,source),(200,None,ok)],
    [(301,'example-region',None),(403,None,deny),(200,None,ok)],
):
    read=Mock(side_effect=responses)
    with patch.dict(find.__globals__,{'reg_metadata':read}):
        assert find('oktadesk','sample','secret')=='example-region'
        assert read.call_args.args[1:3]==('example-region','versioning')
with patch.dict(find.__globals__,{'reg_metadata':Mock(return_value=(403,'https://untrusted.example',deny))}) as state:
    for bucket in ('oktadesk','../private','a..b'):
        try: find(bucket,'private-id','private-value')
        except ValueError as error: assert 'private' not in str(error)
        else: raise AssertionError('unverified region')
    assert all(c.args[0:2]==('oktadesk','us-east-1') for c in state['reg_metadata'].call_args_list)
`],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});
