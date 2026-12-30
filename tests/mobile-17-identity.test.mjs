import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('Mobile 17 has its own notification silhouette and name while legacy generated inputs remain byte-identical',()=>{
 const result=spawnSync('python3',['-c',String.raw`
import runpy, tempfile, pathlib, xml.etree.ElementTree as ET, re, ast, hashlib
path=pathlib.Path('android/mobile/build.py').resolve()
current=runpy.run_path(str(path))
# Independently generated from ad9ecf892a904f9e7b2deaf4bf683b03bb7d49e8:android/mobile/build.py.
# Historical source SHA-256: a01e8c5007691c9ef8f4f35613941cb3d12a089449928b51dc2251e13d737d32.
# Inputs: versionName 2.0.4, codes 12..16, the unchanged synthetic CA below or None.
# No historical code or Git executable is needed when running this test.
expected={
 (12, False): (28, "8b6feafc71a517404ab30a7d4cf7f4caec48f732d8712dbfa1100d9eeb79013c"),
 (12, True): (30, "21685a2f59eeb415fa122e649f2fd14449f328db4dcc0e0a5e0ce03d0ba0cbc2"),
 (13, False): (29, "97a9ceffebd63eb48d20bf111e42f401c4b3a220606c8bf91d8f2414140ee3bd"),
 (13, True): (31, "02ff68bba89460dbeefdf623b0f5e5a6b32991d720c439ca3882590d2c11a683"),
 (14, False): (34, "a7caabffac3ca7117657d382883c6441be5fd4e5f0886c3f64cc987ef70b12a8"),
 (14, True): (36, "a1855475cba51559055d0e4079252469bb8218edf3c57aa0032393c166e42801"),
 (15, False): (40, "63564e4597704e741ccadbbf4cba805fc70ba57fcd3d65777a6ef870c95d51ea"),
 (15, True): (42, "0f657e4c1b8c3cf63fe4f3c1cb04cef95837644f749246d5a3bda841b0bd754f"),
 (16, False): (40, "f2fb27adc264cebd21ee7741d166fdffccdcef3b6f35d8008c87797af4f66f4e"),
 (16, True): (42, "1c05189339d25449916547fd0b371ce1d6ead78d1f48f5eedf53406fe27bc1f3"),
}

attr=current['ATTR']
def fingerprint(root):
 entries=list(root.rglob('*'))
 assert not any(p.is_symlink() for p in entries), 'Unexpected prepared symlink'
 files=sorted((p for p in entries if p.is_file()),key=lambda p:p.relative_to(root).as_posix().encode('utf-8'))
 # Unambiguous framing: domain + u64 file count, then u32 path length, UTF-8 POSIX
 # relative path, u64 byte length and complete file bytes. All lengths are big-endian.
 digest=hashlib.sha256(b'okta-mobile-prepared-tree-v1\0')
 digest.update(len(files).to_bytes(8,'big'))
 for p in files:
  name=p.relative_to(root).as_posix().encode('utf-8');data=p.read_bytes()
  digest.update(len(name).to_bytes(4,'big'));digest.update(name)
  digest.update(len(data).to_bytes(8,'big'));digest.update(data)
 return len(files),digest.hexdigest()
with tempfile.TemporaryDirectory() as work:
 root=pathlib.Path(work)
 ca=root/'synthetic.pem';ca.write_text('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n'.replace('\\n','\n'))
 for code in range(12,17):
  for test_ca in (None,ca):
   new=root/('new'+str(code)+str(bool(test_ca)));new.mkdir()
   current['prepare'](new,'2.0.4',code,test_ca)
   actual=fingerprint(new)
   assert actual==expected[(code,bool(test_ca))], (code,bool(test_ca),actual)
 for test_ca in (None,ca):
  target=root/('future'+str(bool(test_ca)));target.mkdir()
  current['prepare'](target,'2.0.5',17,test_ca)
  values=ET.parse(target/'res/values/app.xml').getroot()
  names=[e.text for e in values if e.tag=='string']
  assert ('Okta-Desk · Тест' if test_ca else 'Okta-Desk') in names
  icon=ET.parse(target/'res/drawable/desk_notification.xml').getroot()
  assert icon.get(attr+'width')=='24dp' and icon.get(attr+'height')=='24dp'
  assert all(p.get(attr+'fillColor')=='#FFFFFFFF' for p in icon.iter('path'))
  assert (target/'res/drawable/desk_mark.xml').read_bytes()==pathlib.Path('android/res/drawable/desk_mark.xml').read_bytes()
  java=target/'src/ru/oktabrew/desk/mobile'
  assert 'setSmallIcon(R.drawable.desk_notification)' in (java/'DeskPushClient.java').read_text()
  assert '@drawable/desk_notification' in (target/'AndroidManifest.xml').read_text()
  for name in ('DeskUpdates','MobileInstallerActivity','MobileWebRelease'):
   assert 'Okta-Desk Mobile' not in (java/(name+'.java')).read_text()
 fixture=pathlib.Path('tests/android/mobile_fixture.py').read_text()
 client= [int(x) for x in re.search(r'if \(!\[(.*?)\]\.includes',fixture).group(1).split(',')]
 server=ast.literal_eval('('+re.search(r'not in \((.*?)\)',fixture).group(1)+')')
 cli=ast.literal_eval('('+re.search(r'choices=\((.*?)\)',pathlib.Path('tests/android/mobile_upgrade.py').read_text()).group(1)+')')
 assert client==list(range(12,23)) and server==tuple(range(12,23))
 assert cli==tuple(range(13,23))
 for values in (client,server,cli):assert 20 in values and 21 in values and 22 in values and 23 not in values
`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
