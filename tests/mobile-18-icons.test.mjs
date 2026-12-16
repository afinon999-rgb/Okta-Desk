import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('approved icon18 resources reproduce masters and preserve generated Mobile 12–17 inputs',()=>{
 const result=spawnSync('python3',['-c',String.raw`
import runpy, tempfile, pathlib, hashlib, json, struct
path=pathlib.Path('android/mobile/build.py').resolve()
current=runpy.run_path(str(path))
baseline=__import__('json').loads(pathlib.Path('tests/android/mobile-input-sha256.json').read_text())
assert [(r['versionCode'],r['versionName']) for r in baseline['versions']]==[(c,f'2.0.{c-12}') for c in range(12,18)]
assert hashlib.sha256(pathlib.Path('design/octopus-a-white/A-Ribbon/Icon.svg').read_bytes()).hexdigest()=='cc323211081e38e98c6dba6a576d2b231090d3b99d6c6977071eaa2e4b852081'
# SHA pins below preserve every pixel/alpha byte previously checked with Pillow.
# Header checks retain explicit dimension contracts without optional CI dependencies.
def png_size(path):
 raw=path.read_bytes()
 assert raw[:8]==b'\x89PNG\r\n\x1a\n'
 assert raw[12:16]==b'IHDR' and raw[24:29]==bytes((8,6,0,0,0))
 return struct.unpack('>II',raw[16:24])
resource_hashes=json.loads(pathlib.Path('tests/android/icon18-sha256.json').read_text())
for name,expected in resource_hashes.items():
 assert hashlib.sha256(pathlib.Path(name).read_bytes()).hexdigest()==expected,name
assert {p.as_posix() for p in pathlib.Path('android/mobile/icon18/res').rglob('*') if p.is_file()} <= resource_hashes.keys()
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
     assert png_size(png)==(size,size)
    manifest=(new/'AndroidManifest.xml').read_text()
    assert 'ru.oktabrew.desk.mobile' in manifest and 'versionCode="18"' in manifest and 'versionName="2.0.6"' in manifest
    assert '@drawable/desk_notification' in manifest
    assert 'setSmallIcon(R.drawable.desk_notification)' in (new/'src/ru/oktabrew/desk/mobile/DeskPushClient.java').read_text()
for name,size in [('app-180.png',180),('app-192.png',192),('app-512.png',512),('desk-maskable-192.png',192),('desk-maskable-512.png',512)]:
 assert png_size(pathlib.Path('public')/name)==(size,size),name
assert png_size(pathlib.Path('public/desk-badge-96.png'))==(96,96)
for master,output in [('A-Ribbon/Icon-180.png','app-180.png'),('A-Ribbon/Icon-192.png','app-192.png'),('A-Ribbon/Icon-512.png','app-512.png'),('A-Ribbon/Maskable-192.png','desk-maskable-192.png'),('A-Ribbon/Maskable-512.png','desk-maskable-512.png'),('Common/Favicon-16.png','desk-favicon-16.png'),('Common/Favicon-32.png','desk-favicon-32.png'),('Common/Notification-96.png','desk-badge-96.png')]:
 assert (pathlib.Path('design/octopus-a-white')/master).read_bytes()==(pathlib.Path('public')/output).read_bytes()
`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
