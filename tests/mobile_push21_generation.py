"""Offline generation/signing policy rehearsal; no APK, account or signing key is used."""
from pathlib import Path
import hashlib,json,runpy,tempfile,xml.etree.ElementTree as ET
ROOT=Path(__file__).resolve().parents[1]
module=runpy.run_path(str(ROOT/'android/mobile/build.py'));prepare=module['prepare'];ATTR=module['ATTR']
# Derived once from the complete android/ archive at 8291cee9b4524394351fd2d310883b618dd7dcb4.
# Inputs: versionName 2.0.8, codes 12..20, None or the unchanged AQID test CA below.
# SHA256 of ASCII canonical JSON: sorted [[relative POSIX path, SHA256(file bytes)], ...],
# ensure_ascii=True and separators=(',', ':'). Count is checked independently.
# Runtime verification needs no repository history, Git executable or Android SDK.
PINS = {
 (12, False): (28, 'dea54cbfc58cf1579054d3c23a5cdc117faa9ff99f00b4c0e58d9cc0ed18f654'),
 (12, True): (30, '5b1422642a7571dee092be7ba095f0920704abeca3225a2350532eb96dffde37'),
 (13, False): (29, '8d518a824286af77f824a1818f360f755a1a29198d0ba8605c0ca7e798d2fa5f'),
 (13, True): (31, 'e9c962bc24b40a4d61362d247730ae728ed40f9f6d7b036ed0e839061e293547'),
 (14, False): (34, 'b37aaa3bc574a729b814ddd1b4aa8f3343a2d9a25c1da7ec70606516c94096c5'),
 (14, True): (36, 'e6679c9fbcd04607f55a2dcd096ade528d527ede9881b38d6b0c8bee84b73186'),
 (15, False): (40, 'cc9ae9bf87a75d2d95399a610e83119ac9c92bbd6c21f295182bf3e9b9441c5a'),
 (15, True): (42, '376624c6d592ed50cac4f09c54b08e134a44de65c28c6d11bd6ad43a902af3de'),
 (16, False): (40, 'd1559dac2c6ae5694990b7bdf533470fc6e295075d1e53dac2fa9b7e59bdf4a0'),
 (16, True): (42, '2ba1e138952346a271cad649f665bddc75d510fe98cc2be245701cb6815224ec'),
 (17, False): (41, '1fffa43d0ced769d743c78b427c6bd35e24fe2d2668ade4517c0f27afac58037'),
 (17, True): (43, 'b678ad9e217cc7d986153af3656243ba67b441f5df2a0cf08660842bf4c5b6f3'),
 (18, False): (47, '3d6c84322b8ce9b1425ace8899de9024c775de6314fa77fabed3060e5c74c228'),
 (18, True): (49, '44b82020e1282ae1b991c3885da790ea77f98ee66b51f19fca54e2a9a948f6af'),
 (19, False): (48, 'e35f848462df86d7519fe99cb72d853cf94ac8e96413f94e4ace65a7fca9e190'),
 (19, True): (50, '7da24d46f53a99707cb9bc175a597f033e590ec2d3c82f6141f398a35344886b'),
 (20, False): (48, '8c2a6ed2622d4ef4274ebbf833bc1bdd9c8c3a7b9fdfb98f9ff49c6a097df59f'),
 (20, True): (50, '62c920747802ee605fcf6df9264c03b296a6caf1ded78b8387f608682635c043'),
}
def files(root):return {p.relative_to(root).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in root.rglob('*') if p.is_file()}
def fingerprint(root):
 assert not any(p.is_symlink() for p in root.rglob('*')), 'Unexpected generated symlink'
 paths=sorted(files(root).items())
 encoded=json.dumps(paths,ensure_ascii=True,separators=(',',':')).encode('ascii')
 return len(paths),hashlib.sha256(encoded).hexdigest()
def blocked(call):
 try:call()
 except ValueError:return
 raise AssertionError('Unreviewed native component accepted')
def tree_from_xml(root):
 lines=['E: manifest (line=1)']
 for permission in root.findall('uses-permission'):lines.extend(['  E: uses-permission (line=1)','    A: android:name(0x1)="'+permission.get(ATTR+'name')+'"'])
 app=root.find('application');lines.append('  E: application (line=1)')
 for key in ['allowBackup','usesCleartextTraffic']:lines.append('    A: android:'+key+'(0x1)='+app.get(ATTR+key))
 for component in app:
  if component.tag not in ('activity','activity-alias','service','receiver','provider'):continue
  lines.append('    E: '+component.tag+' (line=1)')
  for key in ['name','exported','permission','authorities','grantUriPermissions']:
   value=component.get(ATTR+key)
   if value is not None:lines.append('      A: android:'+key+'(0x1)='+(value if value in ('true','false') else '"'+value+'"'))
 return '\n'.join(lines)+'\n'

gate=runpy.run_path(str(ROOT/'scripts/verify-android-release.py'));sign=runpy.run_path(str(ROOT/'android/mobile/sign.py'))
assert hashlib.sha256((ROOT/'android/mobile/sign.py').read_bytes()).hexdigest()=='b468f7f22365846fb7187e9e6b5d56429fded6b560fa6a748a5f2190de57bd14'
with tempfile.TemporaryDirectory(prefix='mobile21-generation-') as work:
 root=Path(work);ca=root/'synthetic.pem';ca.write_text('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n')
 for code in range(12,21):
  for testing in [False,True]:
   import shutil
   source=root/'generated';source.mkdir()
   prepare(source,'2.0.8',code,ca if testing else None)
   actual=fingerprint(source)
   assert actual==PINS[(code,testing)],(code,testing,actual,'legacy generation changed')
   shutil.rmtree(source)
 for testing in [False,True]:
  old=root/('20-'+str(testing));new=root/('21-'+str(testing));old.mkdir();new.mkdir()
  prepare(old,'2.0.9',20,ca if testing else None);prepare(new,'2.0.9',21,ca if testing else None)
  package=Path('src/ru/oktabrew/desk/mobile')
  before=ET.parse(old/'AndroidManifest.xml').getroot();after=ET.parse(new/'AndroidManifest.xml').getroot()
  assert after.get(ATTR+'versionCode')=='21' and after.get(ATTR+'versionName')=='2.0.9'
  assert [ET.tostring(p) for p in before.findall('uses-permission')]==[ET.tostring(p) for p in after.findall('uses-permission')]
  jobs=after.find('application').findall("service[@"+ATTR+"name='.DeskPushRetryJob']")
  assert len(jobs)==1 and jobs[0].attrib=={ATTR+'name':'.DeskPushRetryJob',ATTR+'exported':'false',ATTR+'permission':'android.permission.BIND_JOB_SERVICE'}
  after.find('application').remove(jobs[0]);after.set(ATTR+'versionCode','20');assert ET.tostring(before)==ET.tostring(after)
  allowed={'AndroidManifest.xml',*[str(package/(name+'.java')) for name in ['DeskPushClient','DeskPushService','DeskActivity','DeskWebActivity']]}
  old_files,new_files=files(old),files(new)
  for name,checksum in old_files.items():
   if name not in allowed:assert new_files[name]==checksum,name
  added=set(new_files)-set(old_files);assert added=={str(package/'DeskPushRetry.java'),str(package/'DeskPushRetryJob.java')},added
  for name in ['MobileInstallerActivity','MobileInstallerCheckpoint','MobileInstallerGate']:
   assert (old/package/(name+'.java')).read_bytes()==(new/package/(name+'.java')).read_bytes(),name
  for name in ['DeskActivity','DeskWebActivity']:assert 'DeskPushClient.refresh(getApplicationContext());' in (new/package/(name+'.java')).read_text()
  net=(new/package/'DeskNet.java').read_text()
  assert ('static final String HOST = "localhost";' in net and '":8443"' in net and 'desk.oktabrew.ru' not in net) if testing else 'static final String HOST = "desk.oktabrew.ru";' in net
  if testing:
   assert (new/'res/raw/pilot_ca.pem').read_text()==ca.read_text();assert 'localhost' in (new/'res/xml/pilot_network.xml').read_text()
  else:
   compiled=tree_from_xml(ET.parse(new/'AndroidManifest.xml').getroot())
   sign['check_notification_components'](compiled,True,True)
   blocked(lambda:sign['check_notification_components'](compiled,True,False))
   permissions=[p.get(ATTR+'name') for p in before.findall('uses-permission')]
   badging="package: name='ru.oktabrew.desk.mobile' versionCode='21' versionName='2.0.9'\n"+'\n'.join("uses-permission: name='"+p+"'" for p in permissions)+"\nuses-feature-not-required: name='android.hardware.microphone'\n"
   assert gate['check_manifest'](badging,compiled,gate['MOBILE'])==sorted(permissions)
   jobline='    E: service (line=1)\n      A: android:name(0x1)=".DeskPushRetryJob"\n      A: android:exported(0x1)=false\n      A: android:permission(0x1)="android.permission.BIND_JOB_SERVICE"\n'
   assert jobline in compiled
   for broken in [compiled.replace(jobline,''),compiled+jobline,compiled.replace(jobline,jobline.replace('=false','=true')),compiled.replace(jobline,jobline.replace('android.permission.BIND_JOB_SERVICE','android.permission.INTERNET')),compiled.replace(jobline,jobline+'      A: android:exported(0x1)=false\n'),compiled.replace('android:allowBackup(0x1)=false','android:allowBackup(0x1)=true')]:
    blocked(lambda:sign['check_notification_components'](broken,True,True));blocked(lambda:gate['check_manifest'](badging,broken,gate['MOBILE']))
   blocked(lambda:gate['check_manifest'](badging+"uses-permission: name='android.permission.RECEIVE_BOOT_COMPLETED'\n",compiled,gate['MOBILE']))
   legacybadging=badging.replace("versionCode='21'","versionCode='20'");blocked(lambda:gate['check_manifest'](legacybadging,compiled,gate['MOBILE']))
  # Pin the complete official generation, including test-only network inputs.
  assert fingerprint(new)==((52,'417cb68ecdd04fb95e010f403e1d7d9052f9dc2396542e058da18e86bfa1900b') if testing else
                            (50,'001dd1d2dd499f97aff1336f10a49575f14c941966d9a4ae4103f28c1f11c511'))
  future=root/('22-'+str(testing));future.mkdir()
  prepare(future,'2.0.10',22,ca if testing else None)
  current,future_files=files(new),files(future)
  assert current.keys()==future_files.keys()
  assert {name for name in current if current[name]!=future_files[name]}=={
    'AndroidManifest.xml',str(package/'DeskPushClient.java'),str(package/'DeskPushRetry.java')}
  manifest=(future/'AndroidManifest.xml').read_bytes()
  assert manifest.replace(b'android:versionCode="22"',b'android:versionCode="21"').replace(
      b'android:versionName="2.0.10"',b'android:versionName="2.0.9"')==(new/'AndroidManifest.xml').read_bytes()
  if not testing:
   future_badging=badging.replace("versionCode='21'","versionCode='22'").replace("versionName='2.0.9'","versionName='2.0.10'")
   assert gate['check_manifest'](future_badging,tree_from_xml(ET.fromstring(manifest)),gate['MOBILE'])==sorted(permissions)
print('Mobile21 offline generation: 12–20 byte-identical in both modes; installer20 retained; exact sole job and negative signing checks passed')
