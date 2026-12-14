"""One disposable emulator. Only client settings enter the test runner.
The service account, live TLS keys and employee data are never available here.
"""
import base64, json, os, re, secrets, subprocess, sys, time, io, zipfile
from pathlib import Path
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

def to64(b): return base64.urlsafe_b64encode(b).decode().rstrip('=')
def binary(s): return base64.urlsafe_b64decode(s+'='*(-len(s)%4))
def public(k): return k.public_key().public_bytes(serialization.Encoding.Raw,serialization.PublicFormat.Raw)
def derive(private,peer,run):
    return AESGCM(HKDF(algorithm=hashes.SHA256(),length=32,salt=None,info=('desk-qa:'+run).encode()).derive(private.exchange(X25519PublicKey.from_public_bytes(peer))))
def seal(box,m,label):
    iv=secrets.token_bytes(12)
    return to64(iv+box.encrypt(iv,json.dumps(m).encode(),label.encode()))
def unseal(box,s,label):
    raw=binary(s)
    return json.loads(box.decrypt(raw[:12],raw[12:],label.encode()))

if __name__=='__main__':
    os.umask(0o077)
    temp=Path(os.environ['RUNNER_TEMP'])
    run=os.environ['GITHUB_RUN_ID']
    cmd=sys.argv[1]
    incoming=os.environ.get('BATCH','')
    if cmd=='reply':
        assert re.fullmatch(r'reply\.\d{7,18}\.[A-Za-z0-9_-]{80,1024}',incoming)
        _,target,data=incoming.split('.')
        (temp/'sealed.txt').write_text(data)
        with open(os.environ['GITHUB_OUTPUT'],'a') as f: print('target='+target,file=f)
        sys.exit(0)
    if cmd=='begin':
        assert re.fullmatch(r'stand\.[A-Za-z0-9_-]{43}',incoming)
        private=X25519PrivateKey.generate()
        (temp/'peer.pub').write_text(to64(public(private)))
        (temp/'session').write_bytes(private.private_bytes(serialization.Encoding.Raw,serialization.PrivateFormat.Raw,serialization.NoEncryption()))
        (temp/'controller.pub').write_text(incoming.split('.')[1])
        sys.exit(0)
    key=derive(X25519PrivateKey.from_private_bytes((temp/'session').read_bytes()),binary((temp/'controller.pub').read_text()),run)
    if cmd=='config':
        def api(s):
            return subprocess.check_output(['gh','api','repos/afinon999-rgb/Okta-Desk/actions/'+s],stderr=subprocess.DEVNULL,timeout=30)
        for _ in range(60):
            results=json.loads(api('artifacts?name=desk-response-'+run))['artifacts']
            for row in results:
                source=row['workflow_run']
                if source['head_sha']!=os.environ['GITHUB_SHA'] or source['head_branch']!='qa/private-android-delivery' or row['size_in_bytes']>4096:continue
                try:
                    with zipfile.ZipFile(io.BytesIO(api('artifacts/'+str(row['id'])+'/zip'))) as a:
                        data=unseal(key,a.read('sealed.txt').decode(),'client')
                    assert sorted(data)==['apiKey','appId','projectId','senderId']
                    assert data['projectId']=='okta-desk-3de1e' and data['appId']=='1:505281300911:android:bcd029562e22853d21c75a'
                    (temp/'android.json').write_text(json.dumps(data))
                    print('OKTA_CLIENT_CONFIG_READY')
                    sys.exit(0)
                except Exception:continue
            time.sleep(5)
        raise SystemExit('Missing one-time client configuration')
    assert cmd in ('awake','asleep','read')
    data=json.loads((temp/(cmd+'.json')).read_text())
    assert sorted(data)==['android','data','token']
    (temp/(cmd+'.sealed')).write_text(seal(key,data,cmd))
