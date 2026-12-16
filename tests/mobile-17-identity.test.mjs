import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('Mobile 17 keeps its notification silhouette and name independently of icon18',()=>{
 const result=spawnSync('python3',['-c',String.raw`
import runpy, tempfile, pathlib, xml.etree.ElementTree as ET, re, ast
path=pathlib.Path('android/mobile/build.py').resolve()
current=runpy.run_path(str(path))
attr=current['ATTR']
with tempfile.TemporaryDirectory() as work:
 root=pathlib.Path(work)
 ca=root/'synthetic.pem';ca.write_text('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n'.replace('\\n','\n'))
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
 for values in (client,server,cli):assert 17 in values and 18 in values
`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
