import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';
import worker from '../dist/server/index.js';
import {database} from '../scripts/local-db.mjs';
import {legacyRelease} from './android-registry.mjs';
import {approveFixture} from './registration-fixture.mjs';

test('current and archived Android installs require authorization and serve their exact signed bytes',async t=>{
  const release=JSON.parse(await readFile(new URL('../android/release.json',import.meta.url)));
  const original=await readFile(new URL('../android/artifacts/'+release.file,import.meta.url));
  const digest=createHash('sha256').update(original).digest();
  assert.equal(digest.toString('hex'),release.sha256);
  await assert.rejects(access(new URL('../dist/client/android/'+release.file,import.meta.url)),{code:'ENOENT'});
  const entries=unzipSync(original);
  for(const name of ['AndroidManifest.xml','classes.dex','META-INF/MANIFEST.MF'])assert.ok(entries[name]?.length,name);
  assert.ok(Object.keys(entries).some(name=>name.startsWith('META-INF/')&&name.endsWith('.RSA')));
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@example.test'};
  t.after(()=>DB.close());
  for(const id of ['staff','pending'])await DB.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES(?,?,'barista','brew','brew',1,0)").bind(id,id).run();
  await approveFixture(DB,'staff');await approveFixture(DB,'pending');
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='pending'").run();
  const archive=JSON.parse(await readFile(new URL('../android/archive.json',import.meta.url)));
  const quarantine=JSON.parse(await readFile(new URL('../android/quarantine.json',import.meta.url)));
  const bundle=await readFile(new URL('../dist/server/index.js',import.meta.url),'utf8');
  const embeddedApks=[...bundle.matchAll(/["'](UEsDB[A-Za-z0-9+/=]{100,})["']/g)]
    .map(match=>createHash('sha256').update(Buffer.from(match[1],'base64')).digest('hex'));
  assert.ok(embeddedApks.includes(release.sha256));
  assert.ok(quarantine.every(sha=>!embeddedApks.includes(sha)));
  const paths=[['/api/install/android',legacyRelease],...[release,...archive].map(entry=>['/android/'+entry.file,entry])];
  for(const [path,item] of paths){
    const blocked=quarantine.includes(item.sha256);
    const payload=blocked?null:await readFile(new URL('../android/artifacts/'+item.file,import.meta.url));
    const fileDigest=Buffer.from(item.sha256,'hex');
    if(payload)assert.deepEqual(createHash('sha256').update(payload).digest(),fileDigest);
    assert.equal(item.scan.sha256,item.sha256);
    await assert.rejects(access(new URL('../dist/client/android/'+item.file,import.meta.url)),{code:'ENOENT'});
    const get=(id,method='GET',more={})=>worker.fetch(new Request('https://desk.test'+path,{method,headers:{
      ...(id?{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@example.test'}:{}),...more
    }}),env);
    for(const method of ['GET','HEAD']){
      assert.equal((await get(null,method,{'If-None-Match':'*'})).status,401);
      assert.equal((await get('pending',method,{'If-None-Match':'*'})).status,403);
    }
    for(const user of ['owner','staff']){
      const response=await get(user);
      if(blocked){
        for(const res of [response,await get(user,'GET',{'If-None-Match':'*'})]){
          assert.equal(res.status,503);assert.match(res.headers.get('Cache-Control'),/no-store/);
          assert.equal(res.headers.get('Content-Disposition'),null);assert.equal(res.headers.get('ETag'),null);
          assert.match((await res.json()).error,/приостановлен/);
        }
        const head=await get(user,'HEAD',{'If-None-Match':'*'});
        assert.equal(head.status,503);assert.equal(await head.text(),'');
        continue;
      }
      assert.equal(response.status,200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),payload);
      assert.equal(response.headers.get('Content-Digest'),'sha-256=:'+fileDigest.toString('base64')+':');
      assert.equal(response.headers.get('Content-Disposition'),'attachment; filename="'+item.file+'"');
      assert.equal(response.headers.get('Content-Type'),'application/vnd.android.package-archive');
      assert.equal((await get(user,'HEAD')).headers.get('Content-Length'),String(payload.length));
      assert.equal((await get(user,'GET',{'If-None-Match':response.headers.get('ETag')})).status,304);
    }
  }
});

test('Android default HTTP caching can reuse static assets while member data is always reauthorized',async t=>{
  const DB=database(),env={DB};
  t.after(()=>DB.close());
  const fetchPage=(path,headers={})=>worker.fetch(new Request('https://desk.test'+path,{headers}),env);
  const shell=await fetchPage('/');
  assert.match(shell.headers.get('Cache-Control'),/\bno-cache\b/);
  const asset=(await shell.text()).match(/<script type="module" src="(\/assets\/[\w-]+\.js)"/)?.[1];
  assert.ok(asset);
  const script=await fetchPage(asset);
  assert.equal(script.status,200);
  assert.match(script.headers.get('Cache-Control'),/max-age=31536000/);
  assert.match(script.headers.get('Cache-Control'),/immutable/);
  assert.equal((await fetchPage(asset,{'If-None-Match':script.headers.get('ETag')})).status,304);

  for(const id of ['one','two']){
    await DB.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES(?,?,'barista','brew','brew',1,0)").bind(id,id).run();
    await approveFixture(DB,id);
    const identity={'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@example.test'};
    const home=await fetchPage('/api/mobile/home',{...identity,'If-None-Match':'*'});
    assert.equal(home.status,200);
    assert.match(home.headers.get('Cache-Control'),/no-store/);
    assert.equal((await home.json()).viewer.id,id);
  }
  const signedOut=await fetchPage('/api/mobile/home',{'If-None-Match':'*',Cookie:'__Host-okta-desk=signed-out',
    'oai-authenticated-user-id':'one','oai-authenticated-user-email':'one@example.test'});
  assert.equal(signedOut.status,401);
  assert.match(signedOut.headers.get('Cache-Control'),/no-store/);
});
