import test from 'node:test';
import assert from 'node:assert/strict';
import release from '../android/release.json' with {type:'json'};
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {database} from '../scripts/local-db.mjs';
import {createSession} from '../src/server/local-auth.js';
import {legacyRelease} from './android-registry.mjs';
import {approveFixture} from './registration-fixture.mjs';

const root = new URL('../', import.meta.url);
execFileSync(process.execPath,['deploy/sites-handoff/build.mjs'],{cwd:root});
const {default:handoff} = await import('../dist/sites-handoff/index.js');
const previous = 'https://smena-coffee-team.afinon999.chatgpt.site';
const current = 'https://desk.oktabrew.ru';
const request = (path, options) => new Request(previous + path,options);

test('saved public APK links on the previous host point directly to the same download on the current host',async()=>{
  for(const path of ['/download/android/latest.apk','/download/android/mobile.apk']){
    for(const [method,headers] of [['GET',{}],['GET',{'User-Agent':'Mozilla/5.0 (Android) OktaDesk/11'}],['HEAD',{}]]){
      const req=request(path+'?from=install#download',{method,headers});
      const response=await handoff.fetch(req,{});
      assert.equal(response.status,302);
      assert.equal(response.headers.get('Location'),current+path+'#');
      assert.equal(response.headers.get('Referrer-Policy'),'no-referrer');
      assert.equal(response.headers.get('Cache-Control'),'no-store');
      assert.equal(response.body,null);
    }
    assert.equal((await handoff.fetch(request(path,{method:'POST'}),{})).status,410);
  }
});

test('old links open fixed destinations without forwarding credentials, private paths or fragments',async () => {
  for (const [from,to] of [['/register?email=user%40example.test','/register'],['/recover#reset/secret','/recover'],
    ['/?install=android&next=https://example.test','/?install=android'],['/?notifications=android','/?notifications=android'],
    ['/download/android/legacy.apk','/?install=android'],['/room/private?invite=token','/']]) {
    const response = await handoff.fetch(request(from),{});
    assert.equal(response.status,302);
    assert.equal(response.headers.get('Location'),current + to + '#');
    assert.equal(response.headers.get('Referrer-Policy'),'no-referrer');
    assert.equal(response.headers.get('Cache-Control'),'no-store');
  }
  for (const req of [request('/api/state'),request('/api/chat/send',{method:'POST',body:'private'}),request('/mcp'),
    request('/register',{method:'POST',body:'old password'})]) {
    const res = await handoff.fetch(req,{});
    assert.equal(res.status,410);
    assert.equal(res.headers.get('Location'),null);
  }
  assert.equal((await handoff.fetch(new Request(current+'/'),{})).status,421);
  assert.equal((await handoff.fetch(request('/api/schedule/refresh',{method:'POST'}),{})).status,204);
  assert.equal(handoff.scheduled(),undefined);
  assert.match((await (await handoff.fetch(request('/desk-version.json'),{})).json()).build,/^[a-f0-9]{64}$/);
  for (const req of [request('/?desk_android=10',{headers:{'User-Agent':'Android'}}),
    request('/',{headers:{'User-Agent':'Mozilla/5.0 OktaDesk/10'}})]) {
    const result = await handoff.fetch(req,{});
    assert.equal(result.status,200);
    const html = await result.text();
    assert.ok(html.includes('href="https://desk.oktabrew.ru/download/android/latest.apk">Скачать обновление'));
    assert.ok(html.includes('href="https://desk.oktabrew.ru/">Открыть веб-версию'));
    if(release.versionCode>=17){assert.match(html,/Скачайте Okta-Desk\./);assert.doesNotMatch(html,/Mobile/);}else assert.match(html,/Скачайте Okta-Desk Mobile/);
    assert.doesNotMatch(html,/рядом|сохраните прежн|1\.8\.0/i);
  }
  const links=await (await handoff.fetch(request('/.well-known/assetlinks.json'),{})).json();
  assert.deepEqual(links.map(link => link.target.package_name), ['ru.oktabrew.desk']);
});

test('the legacy Android client discovers the signed update only in an approved session',async t => {
  const DB=database(), env={DB,TEAM_OWNER_EMAIL:'owner@example.test'};
  t.after(()=>DB.close());
  const release=legacyRelease;
  for (const id of ['staff','pending']) {
    await DB.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES(?,?,'barista','brew','brew',1,0)").bind(id,id).run();
    await approveFixture(DB,id);
    await DB.prepare('INSERT INTO local_accounts(member_id,email,password_hash) VALUES(?,?,?)').bind(id,id+'@example.test','fixture').run();
  }
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='pending'").run();
  const staff=(await createSession(DB,'staff',1)).split(';')[0];
  const pending=(await createSession(DB,'pending',1)).split(';')[0];
  for (const path of ['/api/mobile/release','/api/install/android','/android/'+release.file]) {
    assert.equal((await handoff.fetch(request(path),env)).status,401);
    assert.equal((await handoff.fetch(request(path,{headers:{Cookie:pending}}),env)).status,403);
    const approved=await handoff.fetch(request(path,{headers:{Cookie:staff}}),env);
    if (path === '/api/mobile/release') {
      assert.equal(approved.status,200);
      assert.deepEqual(await approved.json(),{versionName:release.versionName,versionCode:release.versionCode,sha256:release.sha256,size:release.size});
    } else {
      assert.equal(approved.status,302);
      assert.equal(approved.headers.get('Location'),current+'/?install=android#');
    }
  }
});

test('Sites handoff uses the offered 17+ name and retains safe fixed destinations',async()=>{
 for(const versionCode of [17,18]){
  const metadata={...release,versionCode,versionName:versionCode===17?'2.0.5':'3.0.0'};
  const output=await build({entryPoints:['deploy/sites-handoff/worker.mjs'],bundle:true,write:false,platform:'node',format:'esm',define:{HANDOFF_BUILD:JSON.stringify('0'.repeat(64))},plugins:[{name:'synthetic-release',setup(p){p.onLoad({filter:/android\/release\.json$/},()=>({contents:JSON.stringify(metadata),loader:'json'}));}}]});
  const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].contents).toString('base64')+'#'+versionCode);
  const response=await worker.fetch(request('/?desk_android=11',{headers:{'User-Agent':'Android'}}),{});
  assert.equal(response.status,200);
  const html=await response.text();
  assert.ok(html.includes('<h1>Обновите приложение</h1>'));
  assert.doesNotMatch(html,/Mobile|1\.8\.0|рядом|удалите/i);
  assert.match(html,/2\.0 и новее/);
  assert.match(html,/href="https:\/\/desk\.oktabrew\.ru\/download\/android\/latest\.apk">Скачать обновление/);
  assert.match(html,/href="https:\/\/desk\.oktabrew\.ru\/">Открыть веб-версию/);
 }
});
