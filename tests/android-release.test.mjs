import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import worker from '../dist/server/index.js';
import {packageInstaller} from '../scripts/android-release.mjs';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {createSession} from '../src/server/local-auth.js';
import {mobileRelease} from '../src/server/installer.js';
import {legacyAndroidId,mobileAndroidId,androidChannels} from '../src/mobile-install.js';
import {legacyRelease,mobileReleaseEntry} from './android-registry.mjs';

const root=new URL('../',import.meta.url),release=JSON.parse(await readFile(new URL('android/release.json',root)));
const apk=await readFile(new URL('android/artifacts/'+release.file,root));
const expectedPackage=release.packageName??legacyAndroidId;
const metadata=packageInstaller(release,apk,release.signerSha256,expectedPackage);
const quarantine=JSON.parse(await readFile(new URL('android/quarantine.json',root)));
const publicFields=({versionCode,versionName,sha256,size})=>({versionCode,versionName,sha256,size});

test('opening the native update link in a browser leads to the public Android installer',async()=>{
  const origin='https://desk.oktabrew.ru';
  const url=origin+'/android/check-update?from=profile#updates';
  for(const method of ['GET','HEAD']){
    const response=await worker.fetch(new Request(url,{method}),{});
    assert.equal(response.status,302);
    const target=new URL(response.headers.get('Location'),origin);
    assert.equal(target.href,origin+'/?install=android#');
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.equal(response.body,null);
    const entry=await worker.fetch(new Request(target,{method}),{});
    assert.equal(entry.status,200);
    assert.match(entry.headers.get('Content-Type'),/^text\/html/);
  }
  assert.equal((await worker.fetch(new Request(url,{method:'POST'}),{})).status,405);
});

test('build metadata uses the packaged manifest and exact bytes, including archived releases without newer metadata fields',async()=>{
  assert.equal(metadata.versionName,release.file.slice('Okta-Desk-'.length,-4));
  assert(Number.isSafeInteger(metadata.versionCode)&&metadata.versionCode>0);
  const archive=JSON.parse(await readFile(new URL('android/archive.json',root)));
  for(const prior of archive.filter(item=>!quarantine.includes(item.sha256))){
    const bytes=await readFile(new URL('android/artifacts/'+prior.file,root));
    const packed=packageInstaller(prior,bytes,prior.signerSha256,prior.packageName??legacyAndroidId);
    if((prior.packageName??legacyAndroidId)===expectedPackage)assert(packed.versionCode<metadata.versionCode);assert.equal(packed.file,'Okta-Desk-'+packed.versionName+'.apk');
  }
  for(const update of [{versionCode:metadata.versionCode+1},{versionName:'990.9.9'},{size:apk.length+1},{sha256:'0'.repeat(64)},
    {file:'Okta-Desk-990.9.9.apk'},{packageName:expectedPackage===mobileAndroidId?legacyAndroidId:mobileAndroidId},{signerSha256:'0'.repeat(64)}]){
    assert.throws(()=>packageInstaller({...release,...update},apk,release.signerSha256,expectedPackage));
  }
});

test('native release discovery is a fresh, authorized GET for the current signed installer in both formats',async t=>{
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  for(const [id,format] of [['staff','brew'],['fast','fest'],['pending','brew'],['declined','fest']]){
    await DB.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES(?,?,'barista',?,?,1,0)").bind(id,id,format,format).run();
    await approveFixture(DB,id);
  }
  await DB.prepare("UPDATE staff_registration SET approval_status=member_id WHERE member_id IN ('declined','pending')").run();
  await DB.prepare("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('staff','staff@desk.test','fixture')").run();
  const local=(await createSession(DB,'staff',1)).split(';')[0];
  const request=(id,path,headers,method='GET')=>new Request('https://desk.test'+path,{
    method,headers:{...id&&{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'},...headers}});
  const call=(id,path='/api/mobile/release',headers={},method='GET')=>worker.fetch(request(id,path,headers,method),env);
  for(const [id,headers,status] of [[null,{},401],['pending',{},403],['declined',{},403],['staff',{'X-Okta-Account':'owner'},409],['owner',{Cookie:'__Host-okta-desk=signed-out'},401]]){
    const res=await call(id,'/api/mobile/release',{'If-None-Match':'*',...headers});
    assert.equal(res.status,status);assert.match(res.headers.get('Cache-Control'),/no-store/);
    assert.deepEqual(Object.keys(await res.json()),['error']);
    assert.equal((await call(id,'/api/install/android',headers)).status,status);
  }
  for(const [id,headers] of [['staff',{}],['fast',{}],['owner',{}],[null,{Cookie:local}]]){
    for(const [path,entry] of [[androidChannels.legacy.metadata,legacyRelease],[androidChannels.mobile.metadata,mobileReleaseEntry]]){
      const response=await call(id,path,{'If-None-Match':'*',...headers});
      assert.match(response.headers.get('Cache-Control'),/no-store/);
      if(!entry||quarantine.includes(entry.sha256)){
        assert.equal(response.status,503);assert.deepEqual(Object.keys(await response.json()),['error']);
      }else{
        assert.equal(response.status,200);assert.deepEqual(await response.json(),publicFields(entry));
      }
    }
    const installer=await call(id,'/api/install/android',headers);
    if(quarantine.includes(legacyRelease.sha256)){
      assert.equal(installer.status,503);assert.equal(installer.headers.get('Content-Disposition'),null);
    }else{
      assert.equal(installer.status,200);assert.equal(installer.headers.get('Content-Disposition'),'attachment; filename="'+legacyRelease.file+'"');
      const bytes=Buffer.from(await installer.arrayBuffer());
      assert.equal(bytes.length,legacyRelease.size);assert.equal(createHash('sha256').update(bytes).digest('hex'),legacyRelease.sha256);
    }
  }
  const archived=JSON.parse(await readFile(new URL('android/archive.json',root)));
  const approved=archived.find(item=>!quarantine.includes(item.sha256));
  if(approved){
    const named=await call('staff','/api/mobile/release?file='+approved.file);
    assert.deepEqual(await named.json(),await (await call('staff','/api/mobile/release')).json());
    assert.equal((await call('staff','/android/'+approved.file,{},'HEAD')).status,200);
    // Check the positive discovery contract independently of an incident hold on the current build.
    const packed=packageInstaller(approved,await readFile(new URL('android/artifacts/'+approved.file,root)),approved.signerSha256,approved.packageName??legacyAndroidId);
    const res=await mobileRelease(request('fast','/api/mobile/release',{}),env,packed);
    assert.equal(res.status,200);
    assert.deepEqual(await res.json(),{versionCode:packed.versionCode,versionName:packed.versionName,sha256:packed.sha256,size:packed.size});
  }
  for(const method of ['POST','HEAD','PUT']){
    const res=await call('owner','/api/mobile/release',{},method);
    assert.equal(res.status,405);assert.equal(res.headers.get('Allow'),'GET');assert.match(res.headers.get('Cache-Control'),/no-store/);
  }
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='staff'").run();
  assert.equal((await call(null,'/api/mobile/release',{Cookie:local})).status,403);
  await DB.prepare("DELETE FROM local_sessions WHERE member_id='staff'").run();
  assert.equal((await call('owner','/api/mobile/release',{Cookie:local})).status,401);
});

test('guests get only the verified current APK on its stable download link',async()=>{
  const {latestAndroidPath}=await import('../src/mobile-install.js');
  const request=(path,method='GET',headers={})=>new Request('https://desk.test'+path,{method,headers});
  const fetch=(path,method,headers)=>worker.fetch(request(path,method,headers),{});
  const result=await fetch(latestAndroidPath+'?file=old.apk');
  if(quarantine.includes(release.sha256)){
    assert.equal(result.status,503);
  }else{
    assert.equal(result.status,200);
    assert.equal(result.headers.get('Content-Type'),'application/vnd.android.package-archive');
    assert.match(result.headers.get('Cache-Control'),/no-store/);
    assert.equal(result.headers.get('Content-Disposition'),'attachment; filename="'+release.file+'"');
    assert.equal(result.headers.get('Set-Cookie'),null);
    assert.equal(result.headers.get('Content-Digest'),'sha-256=:'+createHash('sha256').update(apk).digest('base64')+':');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),apk);
    const head=await fetch(latestAndroidPath,'HEAD',{Cookie:'old=irrelevant'});
    assert.equal(head.status,200);assert.equal(head.headers.get('Content-Length'),String(apk.length));assert.equal(head.body,null);
    const cached=await fetch(latestAndroidPath,'GET',{'If-None-Match':'W/'+head.headers.get('ETag')});
    assert.equal(cached.status,304);assert.equal(cached.body,null);
  }
  assert.equal((await fetch(latestAndroidPath,'POST')).status,405);
  assert.equal((await fetch('/download/android/'+release.file)).status,404);
  const {installerResponse}=await import('../src/server/installer.js');
  for(const method of ['GET','HEAD']){
    const withdrawn=installerResponse(request(latestAndroidPath,method,{'If-None-Match':'*'}),null);
    assert.equal(withdrawn.status,503);assert.equal(withdrawn.headers.get('Content-Disposition'),null);
    if(method==='HEAD')assert.equal(withdrawn.body,null);
  }
});

test('iOS release links are either absent or an official App Store or TestFlight listing',async()=>{
  const {validAppleRelease}=await import('../src/mobile-install.js');
  for(const url of [null,'https://apps.apple.com/ru/app/okta-desk/id123456789','https://apps.apple.com/app/id123456',
    'https://testflight.apple.com/join/aBcD1234'])assert.ok(validAppleRelease(url));
  for(const url of [undefined,'','http://apps.apple.com/app/id123','https://apps.apple.com.example.com/app/id123',
    'https://example.com/file.ipa','https://testflight.apple.com/join/example1?goto=x'])assert.equal(validAppleRelease(url),false);
});
