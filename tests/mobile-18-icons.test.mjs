import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('approved icon18 resources reproduce masters and preserve generated Mobile 12–17 inputs',()=>{
 const result=spawnSync('python3',['-c',String.raw`
import runpy, subprocess, tempfile, pathlib, hashlib, xml.etree.ElementTree as ET
from PIL import Image
path=pathlib.Path('android/mobile/build.py').resolve()
current=runpy.run_path(str(path))
baseline=__import__('json').loads(pathlib.Path('tests/android/mobile-input-sha256.json').read_text())
assert [(r['versionCode'],r['versionName']) for r in baseline['versions']]==[(c,f'2.0.{c-12}') for c in range(12,18)]
assert hashlib.sha256(pathlib.Path('design/octopus-a-white/A-Ribbon/Icon.svg').read_bytes()).hexdigest()=='cc323211081e38e98c6dba6a576d2b231090d3b99d6c6977071eaa2e4b852081'
subprocess.run(['python3','scripts/render-app-icons.py','--check'],check=True)
def digest(root):
 h=hashlib.sha256()
 for p in sorted(root.rglob('*')):
  if p.is_file():h.update(p.relative_to(root).as_posix().encode()+b'\0'+hashlib.sha256(p.read_bytes()).digest())
 return h.hexdigest()
with tempfile.TemporaryDirectory() as work:
 root=pathlib.Path(work)
 ca=root/'ca.pem';ca.write_text(baseline['testCA'])
 for code in range(12,19):
  for test_ca in (None,ca):
   new=root/f'new{code}{bool(test_ca)}';new.mkdir()
   current['prepare'](new,f'2.0.{code-12}',code,test_ca)
   if code<18:
    row=next(row for row in baseline['versions'] if row['versionCode']==code)
    assert digest(new)==row['testCA' if test_ca else 'production'],code
   else:
    for p in pathlib.Path('android/mobile/icon18/res').rglob('*'):
     if p.is_file():assert p.read_bytes()==(new/'res'/p.relative_to('android/mobile/icon18/res')).read_bytes()
    assert not (new/'res/drawable/desk_notification.xml').exists(), 'API23 must select an alpha PNG, not the historical evenOdd vector'
    assert (new/'res/drawable-anydpi-v24/desk_notification.xml').is_file()
    for density,size in [('mdpi',24),('hdpi',36),('xhdpi',48),('xxhdpi',72),('xxxhdpi',96)]:
     png=new/f'res/drawable-{density}/desk_notification.png'
     assert png.read_bytes()==pathlib.Path(f'design/octopus-a-white/Common/Notification-{size}.png').read_bytes()
     image=Image.open(png).convert('RGBA')
     assert image.size==(size,size) and image.getchannel('A').getextrema()==(0,255)
     assert all((r,g,b)==(255,255,255) for r,g,b,a in image.getdata() if a)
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
