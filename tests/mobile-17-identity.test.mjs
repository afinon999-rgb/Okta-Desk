import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('Mobile 17 has its own notification silhouette and name while legacy generated inputs remain byte-identical',()=>{
 const result=spawnSync('python3',['-c',String.raw`
import runpy, subprocess, tempfile, pathlib, xml.etree.ElementTree as ET, re, ast
path=pathlib.Path('android/mobile/build.py').resolve()
current=runpy.run_path(str(path))
base={'__file__':str(path),'__name__':'legacy_prepare'}
exec(compile(subprocess.check_output(['git','show','ad9ecf892a904f9e7b2deaf4bf683b03bb7d49e8:android/mobile/build.py']).decode(),str(path),'exec'),base)

attr=current['ATTR']
def tree(root):return {str(p.relative_to(root)):p.read_bytes() for p in root.rglob('*') if p.is_file()}
with tempfile.TemporaryDirectory() as work:
 root=pathlib.Path(work)
 ca=root/'synthetic.pem';ca.write_text('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n'.replace('\\n','\n'))
 for code in range(12,17):
  for test_ca in (None,ca):
   old=root/('old'+str(code)+str(bool(test_ca)));old.mkdir()
   new=root/('new'+str(code)+str(bool(test_ca)));new.mkdir()
   base['prepare'](old,'2.0.4',code,test_ca);current['prepare'](new,'2.0.4',code,test_ca)
   assert tree(old)==tree(new), (code,test_ca)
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
 for values in (client,server,cli):assert 17 in values and 18 not in values
`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
