import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from '../scripts/local-db.mjs';
import {hashPassword,normalizeEmail,hasLocalLogin,createSession,resolveLocalSession,hasLocalSessionCookie,issueToken,inspectToken,
  consumeTokenStatement,checkAuthRate,localAuthEndpoint,readAuthBody} from '../src/server/local-auth.js';

const origin='https://desk.example', password='Две длинные фразы 🌙';
function post(path,body={},headers={}){
  return new Request(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
}
const cookieOnly=responseCookie=>responseCookie.split(';')[0];
async function account(db,hash){
  await db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES('mail:staff','Бариста','barista',1)").run();
  await db.prepare("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('mail:staff','user@example.test',?)").bind(hash).run();
}
test('local password login, generic failures, signout mode and explicit return to Sites',async t=>{
  const db=database();t.after(()=>db.close());
  const hash=await hashPassword(password);
  assert.notEqual(hash,await hashPassword(password));assert(!hash.includes(password));
  await assert.rejects(hashPassword('коротко'));await assert.rejects(hashPassword('😃'.repeat(129)));
  assert.equal(normalizeEmail(' User@Example.Test '),'user@example.test');
  assert.equal(normalizeEmail('user@bad..test'),'');
  await account(db,hash);assert(await hasLocalLogin(db,'mail:staff'));
  const login=(email,pw)=>localAuthEndpoint(post('auth/login',{email,password:pw}),{DB:db},'auth/login');
  const wrong=await login('user@example.test','incorrect phrase'),missing=await login('missing@example.test',password);
  assert.equal(wrong.status,401);assert.equal(missing.status,401);
  assert.deepEqual(await wrong.json(),await missing.json());
  const ok=await login(' User@Example.Test ',password);assert.equal(ok.status,200);
  assert.equal((await ok.json()).member_id,'mail:staff');
  const cookie=ok.headers.get('set-cookie'),value=cookieOnly(cookie),raw=value.slice(value.indexOf('=')+1);
  assert.match(cookie,/^__Host-okta-desk=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax;/);
  const row=await db.prepare('SELECT * FROM local_sessions').first();assert.notEqual(row.digest,raw);assert.match(row.digest,/^[a-f0-9]{64}$/);
  const session=headers=>resolveLocalSession(new Request(origin,{headers}),{DB:db});
  assert.deepEqual({...await session({Cookie:value})},{id:'mail:staff',email:'user@example.test',name:'Бариста'});
  assert.equal(await session({Cookie:value+'; '+value}),null);assert.equal(await session({'X-Okta-User':'mail:staff'}),null);
  const logout=await localAuthEndpoint(post('auth/logout',{}, {Cookie:value}),{DB:db},'auth/logout');
  assert.equal(logout.status,200);assert.match(logout.headers.get('set-cookie'),/^__Host-okta-desk=signed-out;/);
  const marker=new Request(origin,{headers:{Cookie:cookieOnly(logout.headers.get('set-cookie'))}});
  assert(hasLocalSessionCookie(marker));assert.equal(await resolveLocalSession(marker,{DB:db}),null);
  assert.equal(await session({Cookie:value}),null);
  const sites=await localAuthEndpoint(post('auth/use-sites',{}, {Cookie:'__Host-okta-desk=signed-out'}),{DB:db},'auth/use-sites');
  assert.match(sites.headers.get('set-cookie'),/Max-Age=0/);
});
test('existing sessions expire, keep a bounded device history and stop immediately after a credential version change',async t=>{
  const db=database();t.after(()=>db.close());await account(db,'placeholder');
  const start=Date.now(),cookies=[];
  for(let i=0;i<10;i++)cookies.push(cookieOnly(await createSession(db,'mail:staff',1,start+i)));
  assert.equal(await db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'),8);
  const resolve=(i,at)=>resolveLocalSession(new Request(origin,{headers:{Cookie:cookies[i]}}),{DB:db},at);
  assert.equal(await resolve(0,start+20),null);assert((await resolve(9,start+20)).id);
  assert.equal(await resolve(9,start+30*86400000+9),null);
  await db.prepare('UPDATE local_accounts SET version=2').run();
  assert.equal(await resolve(9,start+20),null);await assert.rejects(createSession(db,'mail:staff',1,start+20));
});
test('single-use hashed links reject replay, stale issuance, expiry and deletion while rolling back downstream writes',async t=>{
  const db=database();t.after(()=>db.close());
  const start=Date.now(),id='mail:future',raw=await issueToken(db,id,'activate',start);
  const token=await inspectToken(db,raw,'activate',start+1);assert(token);assert.notEqual(token.digest,raw);
  assert.equal(await inspectToken(db,raw,'reset',start+1),null);
  const apply=(record,at,label)=>db.batch([consumeTokenStatement(db,record,at),db.prepare('INSERT INTO settings(id) VALUES(?)').bind(label)]);
  const replacements=await issueToken(db,id,'activate',start+2);assert.notEqual(raw,replacements);
  await assert.rejects(apply(token,start+3,'stale'),/local_token_claim_valid/);
  const next=await inspectToken(db,replacements,'activate',start+3);
  const parallel=await Promise.allSettled([apply(next,start+4,'winner1'),apply(next,start+4,'winner2')]);
  assert.equal(parallel.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(await inspectToken(db,replacements,'activate',start+5),null);
  const resetRaw=await issueToken(db,id,'reset',start+6),reset=await inspectToken(db,resetRaw,'reset',start+7);
  await assert.rejects(apply(reset,reset.expires_at,'expired'),/local_token_claim_valid/);
  await db.prepare('DELETE FROM local_auth_tokens WHERE member_id=?').bind(id).run();
  await assert.rejects(apply(reset,start+8,'removed'),/local_token_claim_valid/);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM settings WHERE id IN ('expired','removed','stale')").first('n'),0);
});
test('abuse limits are transaction-safe per recipient, edge network and action globally, without attacker-controlled row growth',async t=>{
  const db=database();t.after(()=>db.close());const now=Date.now();
  const attempt=(action,subject,ip,at=now)=>checkAuthRate(post(action,{}, {'CF-Connecting-IP':ip,'X-Forwarded-For':Math.random().toString()}),db,action,subject,at);
  const simultaneous=await Promise.allSettled(Array.from({length:15},()=>attempt('login','m@example.test','192.0.2.1')));
  assert.equal(simultaneous.filter(a=>a.status==='fulfilled').length,8);
  assert.equal(await db.prepare("SELECT hits FROM local_auth_rates WHERE bucket='auth/login/global'").first('hits'),8);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM local_auth_rates WHERE bucket LIKE '%@%'").first('n'),0);
  await attempt('login','m@example.test','192.0.2.1',now+600000);
  for(let i=0;i<35;i++)await attempt('recovery',String(i),'2001:db8:0001:0002::'+(i+1).toString(16));
  await assert.rejects(attempt('recovery','unknown','2001:db8:1:2::abcd'),e=>e.status===429);
  const previous=await db.prepare('SELECT count(*) n FROM local_auth_rates').first('n');
  for(let i=0;i<5;i++)await assert.rejects(attempt('recovery','fake'+i,'2001:db8:1:2::5'),e=>e.status===429);
  assert.equal(await db.prepare('SELECT count(*) n FROM local_auth_rates').first('n'),previous);
  for(let i=0;i<160;i++)await attempt('reset',String(i),'192.0.2.'+i);
  await assert.rejects(attempt('reset','new','203.0.113.9'),e=>e.status===429);
  await attempt('reset','new','203.0.113.9',now+600000);
});
test('auth commands enforce same-origin POST, JSON and a byte limit for non-browser and mobile requests',async t=>{
  const db=database();t.after(()=>db.close());const env={DB:db};
  assert.equal((await localAuthEndpoint(post('auth/logout',{}, {Origin:'https://elsewhere.test'}),env,'auth/logout')).status,403);
  assert.equal((await localAuthEndpoint(new Request(origin+'/api/auth/logout'),env,'auth/logout')).status,405);
  assert.equal((await localAuthEndpoint(post('auth/logout',{}, {'Content-Type':'text/plain'}),env,'auth/logout')).status,415);
  assert.equal((await localAuthEndpoint(post('auth/login',{email:'a'.repeat(8200)}),env,'auth/login')).status,413);
  await assert.rejects(readAuthBody(new Request(origin,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})),e=>e.status===403);
});
