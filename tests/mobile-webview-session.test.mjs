import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {createSession,localSessionDigest} from '../src/server/local-auth.js';
import {mobileRelease} from '../src/server/installer.js';
import {approveFixture} from './registration-fixture.mjs';
import {sha256} from '../src/server/common.js';
const item={versionCode:16,versionName:'2.0.4',sha256:'a'.repeat(64),size:100};
test('WebView session tag is opt-in, domain separated, authorized and absent from legacy/error responses',async t=>{
 const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};t.after(()=>DB.close());
 await DB.prepare("INSERT INTO members(id,name,role,home_format,active_format,role_confirmed,joined_at) VALUES('staff','Synthetic','barista','brew','brew',1,0)").run();
 await approveFixture(DB,'staff');
 await DB.prepare("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('staff','synthetic@desk.test','fixture')").run();
 const first=(await createSession(DB,'staff',1)).split(';')[0],second=(await createSession(DB,'staff',1)).split(';')[0];
 const req=(cookie,path='/api/mobile/release/mobile',opt='1')=>new Request('https://desk.test'+path,{headers:{Cookie:cookie,...opt&&{'X-Okta-Mobile-Session':opt}}});
 const plain=await mobileRelease(req(first,undefined,''),env,item);assert.equal(plain.status,200);assert.equal(plain.headers.get('X-Okta-Mobile-Session'),null);assert.deepEqual(await plain.json(),item);
 const a=await mobileRelease(req(first),env,item),b=await mobileRelease(req(first),env,item),c=await mobileRelease(req(second),env,item);
 const tag=a.headers.get('X-Okta-Mobile-Session');assert.match(tag,/^[a-f0-9]{64}$/);assert.equal(b.headers.get('X-Okta-Mobile-Session'),tag);assert.notEqual(c.headers.get('X-Okta-Mobile-Session'),tag);
 const digest=await localSessionDigest(req(first));assert.notEqual(tag,digest);assert.equal(tag,await sha256('okta/mobile-webview-release-session/v1\0'+digest));assert.equal(a.headers.get('Cache-Control'),'no-store');assert.deepEqual(await a.json(),item);
 assert.equal((await mobileRelease(req(first,'/api/mobile/release'),env,item)).headers.get('X-Okta-Mobile-Session'),null);
 for(const cookie of ['','__Host-okta-desk=signed-out']){const r=await mobileRelease(req(cookie),env,item);assert.equal(r.status,401);assert.equal(r.headers.get('X-Okta-Mobile-Session'),null);}
 await DB.prepare('UPDATE local_sessions SET expires_at=0').run();const expired=await mobileRelease(req(first),env,item);assert.equal(expired.status,401);assert.equal(expired.headers.get('X-Okta-Mobile-Session'),null);
});
