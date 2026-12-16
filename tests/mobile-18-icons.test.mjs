import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('approved icon18 resources reproduce masters and preserve generated Mobile 12–17 inputs',()=>{
 const result=spawnSync('python3',['-c',String.raw`
import runpy, subprocess, tempfile, pathlib, hashlib, xml.etree.ElementTree as ET
from PIL import Image
path=pathlib.Path('android/mobile/build.py').resolve()
current=runpy.run_path(str(path))
base={'__file__':str(path),'__name__':'baseline'}
exec(compile(subprocess.check_output(['git','show','3e6a62763acb7c21c5fab2e4d83c3ed7c7885532:android/mobile/build.py']).decode(),str(path),'exec'),base)
assert hashlib.sha256(pathlib.Path('design/octopus-a-white/A-Ribbon/Icon.svg').read_bytes()).hexdigest()=='cc323211081e38e98c6dba6a576d2b231090d3b99d6c6977071eaa2e4b852081'
subprocess.run(['python3','scripts/render-app-icons.py','--check'],check=True)
def tree(root):return {str(p.relative_to(root)):p.read_bytes() for p in root.rglob('*') if p.is_file()}
with tempfile.TemporaryDirectory() as work:
 root=pathlib.Path(work)
 ca=root/'ca.pem';ca.write_text('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n')
 for code in range(12,19):
  for test_ca in (None,ca):
   new=root/f'new{code}{bool(test_ca)}';new.mkdir()
   current['prepare'](new,'2.0.6' if code==18 else '2.0.5',code,test_ca)
   if code<18:
    old=root/f'old{code}{bool(test_ca)}';old.mkdir();base['prepare'](old,'2.0.5',code,test_ca)
    assert tree(old)==tree(new),code
   else:
    for p in pathlib.Path('android/mobile/icon18/res').rglob('*'):
     if p.is_file():assert p.read_bytes()==(new/'res'/p.relative_to('android/mobile/icon18/res')).read_bytes()
    manifest=(new/'AndroidManifest.xml').read_text()
    assert 'ru.oktabrew.desk.mobile' in manifest and 'versionCode="18"' in manifest and 'versionName="2.0.6"' in manifest
    assert '@drawable/desk_notification' in manifest
    assert 'setSmallIcon(R.drawable.desk_notification)' in (new/'src/ru/oktabrew/desk/mobile/DeskPushClient.java').read_text()
for name in ['app-180.png','app-192.png','app-512.png','desk-maskable-192.png','desk-maskable-512.png']:
 im=Image.open('public/'+name).convert('RGBA')
 assert im.getchannel('A').getextrema()==(255,255),name
 assert im.getpixel((0,0))==(255,255,255,255),name
im=Image.open('public/desk-badge-96.png').convert('RGBA')
assert im.getchannel('A').getextrema()==(0,255)
assert all((r,g,b)==(255,255,255) for r,g,b,a in im.getdata() if a)
`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
