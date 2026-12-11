import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {database} from '../scripts/local-db.mjs';
import {createSession} from '../src/server/local-auth.js';
import {approveFixture} from './registration-fixture.mjs';
import {androidChannels,installerHeads,latestAndroidPath,legacyAndroidId,mobileAndroidId,mobileInstallPage} from '../src/mobile-install.js';
import {initialEmailEntry,signInDestination} from '../src/client/email-session.js';

function syntheticApk(versionCode,versionName,packageName){
  const payload=Buffer.from('synthetic Android route fixture '+versionCode);
  const digest=createHash('sha256').update(payload).digest();
  return {file:'Okta-Desk-'+versionName+'.apk',packageName,versionCode,versionName,sha256:digest.toString('hex'),
    digest:digest.toString('base64'),size:payload.length,body:payload.toString('base64')};
}

const legacy=syntheticApk(11,'1.8.0',undefined);
const mobile=syntheticApk(12,'2.0.0',mobileAndroidId);
const archive=syntheticApk(10,'1.7.1',legacyAndroidId);

test('both installation identities retain their own update history',()=>{
  assert.deepEqual(installerHeads(legacy,[archive]),{legacy:legacy.file,mobile:null});
  assert.deepEqual(installerHeads(mobile,[archive,legacy]),{legacy:legacy.file,mobile:mobile.file});
  assert.throws(()=>installerHeads(mobile,[]));
  assert.throws(()=>installerHeads({...mobile,packageName:'unexpected'},[legacy]));
  const location=new URL('https://desk.test'+mobileInstallPage);
  assert.deepEqual(initialEmailEntry(location,{}),{page:'android-install',direct:true});
  assert.equal(signInDestination(location),mobileInstallPage);
});

async function fixtureWorker(current,older,held){
  const all=[current,...older], data={
    'virtual:android-installer':{current:current.file,channels:installerHeads(current,older),
      installers:Object.fromEntries(all.map(e=>[e.file,held===e.file?null:e]))},
    'virtual:coffee-assets':{'/index.html':{body:Buffer.from('pilot page').toString('base64'),tag:'"fixture"'}}
  };
  const bundle=await build({entryPoints:['src/server/worker.js'],write:false,bundle:true,format:'esm',target:'es2022',
    plugins:[{name:'synthetic-installers',setup(plugin){
      plugin.onResolve({filter:/^virtual:/},args=>({path:args.path,namespace:'fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:JSON.stringify(data[args.path]),loader:'json'}));
    }}]});
  return (await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))).default;
}

test('staff metadata, guest downloads and installer page before, after and during a paused Mobile rollout',async t=>{
  const DB=database();
  t.after(()=>DB.close());
  await DB.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES('pilot','Pilot','barista','brew','brew',1,0)").run();
  await approveFixture(DB,'pilot');
  const request=(path,staff=false,method='GET')=>new Request('https://desk.test'+path,{method,headers:staff?
    {'oai-authenticated-user-id':'pilot','oai-authenticated-user-email':'pilot@desk.test'}:{}});
  for(const [active,older,hold] of [[legacy,[archive],null],[mobile,[archive,legacy],null],[mobile,[legacy],mobile.file]]){
    const worker=await fixtureWorker(active,older,hold);
    const get=(...args)=>worker.fetch(request(...args),{DB,TEAM_OWNER_EMAIL:'owner@desk.test'});
    assert.equal((await get(mobileInstallPage)).status,200);
    const available=active.file===mobile.file&&!hold?mobile:null;
    for(const [channel,item] of [[androidChannels.legacy,legacy],[androidChannels.mobile,available]]){
      assert.equal((await get(channel.metadata)).status,401);
      const meta=await get(channel.metadata,true);
      assert.equal(meta.status,item?200:503);
      if(item)assert.equal((await meta.json()).versionCode,item.versionCode);
      for(const path of [channel.download,...(channel===androidChannels.mobile&&active===mobile?[latestAndroidPath]:[])]){
        const res=await get(path),head=await get(path,false,'HEAD');
        if(active===mobile&&channel===androidChannels.legacy){
          for(const redirect of [res,head]){
            assert.equal(redirect.status,302);
            assert.equal(redirect.headers.get('Location'),'/?install=android#');
            assert.equal(redirect.headers.get('Cache-Control'),'no-store');
            assert.equal(redirect.headers.get('Referrer-Policy'),'no-referrer');
            assert.equal(redirect.body,null);
          }
          assert.equal((await get(path,false,'POST')).status,405);
          continue;
        }
        assert.equal(res.status,item?200:503);assert.equal(head.status,res.status);
        assert.equal((await head.arrayBuffer()).byteLength,0);
        if(item){
          assert.equal(res.headers.get('Content-Digest'),'sha-256=:'+item.digest+':');
          assert.equal(Buffer.from(await res.arrayBuffer()).toString('base64'),item.body);
        }
      }
    }
    for(const path of ['/api/install/android','/android/'+legacy.file]){
      assert.equal((await get(path)).status,401);
      assert.equal(Buffer.from(await (await get(path,true)).arrayBuffer()).toString('base64'),legacy.body);
    }
    if(active===legacy)assert.equal((await get(latestAndroidPath)).headers.get('Content-Digest'),'sha-256=:'+legacy.digest+':');
  }
});

test('independent logins to an employee account can read the same server-side note, a colleague cannot',async t=>{
  const DB=database();
  t.after(()=>DB.close());
  for(const id of ['pilot','colleague']){
    await DB.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES(?,?,'manager','brew','brew',1,0)").bind(id,id).run();
    await approveFixture(DB,id);
    await DB.prepare('INSERT INTO local_accounts(member_id,email,password_hash) VALUES(?,?,?)').bind(id,id+'@desk.test','fixture').run();
  }
  const session=async id=>(await createSession(DB,id,1)).split(';')[0];
  const old=await session('pilot'), next=await session('pilot'), other=await session('colleague');
  assert.notEqual(old,next);
  const worker=await fixtureWorker(mobile,[legacy],null);
  const call=(cookie,body)=>worker.fetch(new Request('https://desk.test/api/notebook',{method:body?'POST':'GET',
    headers:{Cookie:cookie,Origin:'https://desk.test','Content-Type':'application/json'},body:body&&JSON.stringify(body)}),{DB,TEAM_OWNER_EMAIL:'owner@desk.test'});
  const data={action:'save',id:crypto.randomUUID(),version:0,body:'Синтетическая запись пилота',due_at:null};
  const saved=await call(old,data);
  assert.equal(saved.status,200,await saved.clone().text());
  for(const cookie of [next,old,other]){
    const response=await call(cookie);
    assert.equal(response.status,200);
    const items=(await response.json()).items;
    assert.deepEqual(items.map(item=>item.body),cookie===other?[]:[data.body]);
  }
});

test('Mobile system video chooser is gated by shell version and preserves prior Android manifests',async()=>{
  const {spawnSync}=await import('node:child_process');
  const result=spawnSync('python3',['-c',`
import importlib.util, tempfile, pathlib, xml.etree.ElementTree as ET
spec = importlib.util.spec_from_file_location('mobile_build', 'android/mobile/build.py')
mobile = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mobile)
for code in (12, 13):
    with tempfile.TemporaryDirectory() as work:
        source=pathlib.Path(work)
        mobile.prepare(source, '2.0.'+str(code-12), code, None)
        directory=source/'src/ru/oktabrew/desk/mobile'
        main=(directory/'DeskWebActivity.java').read_text()
        assert ('videoCapture.start(' in main) == (code >= 13)
        assert ('videoCapture.result(' in main) == (code >= 13)
        assert (directory/'VideoCapture.java').exists() == (code >= 13)
        if code >= 13:
            assert main.count('videoCapture.cancel()') >= 2
        permissions={e.get('{http://schemas.android.com/apk/res/android}name')
                     for e in ET.parse(source/'AndroidManifest.xml').findall('uses-permission')}
        assert 'android.permission.CAMERA' not in permissions
        assert 'android.permission.READ_MEDIA_VIDEO' not in permissions
`],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});
