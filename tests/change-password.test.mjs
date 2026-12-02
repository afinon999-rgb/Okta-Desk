import assert from 'node:assert/strict';
import test from 'node:test';
import {handleApi} from '../src/server/api.js';
import {database} from '../scripts/local-db.mjs';
import {createSession,hashPassword,inspectToken,issueToken,matchesPassword} from '../src/server/local-auth.js';
import {registrationDetails} from './registration-fixture.mjs';

const origin='https://desk.test',old='Старая длинная фраза',replacement='Новая надёжная фраза 🔐';
async function fixture(t,{linked=false}={}){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>DB.close());
  const id=linked?'existing-member':'mail:member',email='employee@desk.test';
  const native={'oai-authenticated-user-id':id,'oai-authenticated-user-email':email};
  const request=(path,body,headers={})=>handleApi(new Request(origin+'/api/'+path,{method:body===undefined?'GET':'POST',
    headers:{origin,'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)}),env);
  const ok=async(path,body,headers)=>{const r=await request(path,body,headers);assert.equal(r.status,200,await r.clone().text());return r.json();};
  await DB.batch([
    DB.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed) VALUES(?,'Сотрудник','barista',1,'brew','brew',1)").bind(id),
    DB.prepare("INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status) VALUES(?,?,'Иван Иванов','1996-01-01','male',?)").bind(id,email,linked?'approved':'pending'),
    DB.prepare('INSERT INTO local_accounts(member_id,email,password_hash) VALUES(?,?,?)').bind(id,email,await hashPassword(old))
  ]);
  const session=async()=>({Cookie:(await createSession(DB,id,1)).split(';')[0]});
  const change=(headers,body={current_password:old,new_password:replacement})=>request('account/password',body,{'X-Okta-Account':id,...headers});
  return {env,DB,id,email,native,request,ok,session,change};
}

test('changing password rotates only the current local device, invalidates existing reset links and supports requesting a new recovery',async t=>{
  const {DB,id,email,ok,request,session,change}=await fixture(t);
  const current=await session(),remote=await session();
  const owner={'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@desk.test'};
  await ok('format/choose',{...registrationDetails('owner@desk.test'),role:'barista',format:'brew'},owner);
  const recovery=async()=>{
    await ok('auth/recovery',{email});
    const link=await ok('staff/email-link',{id,purpose:'reset'},owner);
    return new URL(link.url).hash.split('/').at(-1);
  };
  const raw=await recovery();
  const changeResult=await change(current);
  assert.equal(changeResult.status,200,await changeResult.clone().text());
  assert.deepEqual(await changeResult.json(),{changed:true});
  const cookie=changeResult.headers.get('Set-Cookie');assert.match(cookie,/HttpOnly; Secure; SameSite=Lax/);
  const rotated={Cookie:cookie.split(';')[0]};
  assert.notEqual(current.Cookie,rotated.Cookie);
  assert.equal((await ok('state',undefined,rotated)).viewer.id,id);
  for(const headers of [current,remote])assert.equal((await request('state',undefined,headers)).status,401);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM local_sessions').first('n'),1);
  assert.equal(await inspectToken(DB,raw,'reset'),null);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM email_access_requests').first('n'),0);
  assert.equal((await request('auth/reset',{token:raw,password:old})).status,400);
  assert.equal((await request('auth/login',{email,password:old})).status,401);
  await ok('auth/login',{email,password:replacement});
  // An actual forgotten-password flow still works independently after a change.
  const next=await recovery();
  await ok('auth/reset',{token:next,password:'Пароль после восстановления'});
  assert.equal((await request('state',undefined,rotated)).status,401);
  await ok('auth/login',{email,password:'Пароль после восстановления'});
});

test('trusted Sites users with a linked login change only their own email credential and remain in Sites',async t=>{
  const {DB,id,email,native,session,change,request,ok}=await fixture(t,{linked:true}),remote=await session();
  const update=await change(native);
  assert.equal(update.status,200,await update.clone().text());assert.equal(update.headers.get('Set-Cookie'),null);
  const state=await ok('state',undefined,native);assert.equal(state.viewer.auth_method,'sites');assert.equal(state.viewer.id,id);
  assert.equal((await request('state',undefined,remote)).status,401);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM local_sessions').first('n'),0);
  assert.equal((await change({...native,'oai-authenticated-user-email':'different@desk.test'},{current_password:replacement,new_password:old})).status,403);
  await ok('auth/login',{email,password:replacement});
  assert.equal((await request('account/password',{current_password:old,new_password:replacement},{
    'oai-authenticated-user-id':'other','oai-authenticated-user-email':'other@desk.test','X-Okta-Account':'other'})).status,409);
});

test('wrong current password, weak or identical replacement, stale account and foreign origin leave access unchanged',async t=>{
  const {id,DB,request,change,session,ok}=await fixture(t),current=await session();
  const raw=await issueToken(DB,id,'reset');
  assert.equal((await change({...current,Origin:'https://bad.test'})).status,403);
  assert.equal((await change({...current,'X-Okta-Account':'another-member'})).status,409);
  assert.equal((await request('account/password',{current_password:old,new_password:replacement},current)).status,409);
  assert.equal((await request('account/password',undefined,current)).status,405);
  assert.equal((await change(current,{current_password:replacement,new_password:'Новый другой пароль'})).status,400);
  assert.equal((await change(current,{current_password:old,new_password:'123'})).status,400);
  assert.equal((await change(current,{current_password:old,new_password:old})).status,400);
  assert.equal((await change(current,{current_password:old,new_password:replacement,member_id:'another-member'})).status,400);
  assert.equal((await change(current,{current_password:old,new_password:'x'.repeat(4100)})).status,413);
  assert.equal((await ok('state',undefined,current)).viewer.id,id);
  assert.equal(await DB.prepare('SELECT version FROM local_accounts WHERE member_id=?').bind(id).first('version'),1);
  assert(await inspectToken(DB,raw,'reset'));
  const wrong=()=>change(current,{current_password:'Ошибочная фраза',new_password:replacement});
  for(let i=0;i<3;i++)assert.equal((await wrong()).status,400);
  assert.equal((await wrong()).status,429);
});

test('competing rotations have exactly one winner and cannot invalidate its new session',async t=>{
  const {DB,id,session,change,ok}=await fixture(t),a=await session(),b=await session();
  const other='Ещё одна длинная новая фраза';
  const responses=await Promise.all([change(a),change(b,{current_password:old,new_password:other})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const winner=responses.findIndex(r=>r.status===200),cookie=responses[winner].headers.get('Set-Cookie').split(';')[0];
  assert.equal(responses[1-winner].headers.get('Set-Cookie'),null);
  assert.equal((await ok('state',undefined,{Cookie:cookie})).viewer.id,id);
  const account=await DB.prepare('SELECT * FROM local_accounts').first();
  assert.equal(account.version,2);assert(await matchesPassword(winner===0?replacement:other,account.password_hash));
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM local_sessions').first('n'),1);
});

test('a device revoked during password hashing cannot issue itself a new session or cancel a reset',async t=>{
  const {env,DB,id,session,change}=await fixture(t),current=await session();
  const reset=await issueToken(DB,id,'reset');
  let revoked=false;
  env.DB={...DB,batch:async statements=>{
    // Rotation has five statements for local users. The built-in rate check has four.
    if(!revoked&&statements.length===5){revoked=true;await DB.prepare('DELETE FROM local_sessions WHERE member_id=?').bind(id).run();}
    return DB.batch(statements);
  }};
  const r=await change(current);assert.equal(r.status,409);assert.equal(r.headers.get('Set-Cookie'),null);
  assert.equal(await DB.prepare('SELECT version FROM local_accounts').first('version'),1);
  assert(await inspectToken(DB,reset,'reset'));
});
