import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../dist/server/index.js';
import {database} from '../scripts/local-db.mjs';
import {registrationDetails} from './registration-fixture.mjs';

test('an ambient Sites owner never replaces the selected email account or signed-out state until explicitly requested',async t=>{
  const DB=database(),origin='https://desk.example.test',owner='ambient-owner',ownerEmail='owner@example.test';
  const env={DB,TEAM_OWNER_EMAIL:ownerEmail};
  t.after(()=>DB.close());
  const fromOwner={'oai-authenticated-user-id':owner,'oai-authenticated-user-email':ownerEmail};
  const call=(path,{cookie,body,source=origin}={})=>worker.fetch(new Request(origin+path,{
    method:body===undefined?'GET':'POST',
    headers:{...fromOwner,...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{Origin:source,'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  }),env);
  const ok=async(path,options)=>{
    const r=await call(path,options);assert.equal(r.status,200,path);return r.json();
  };
  const setCookie=r=>{
    const value=r.headers.get('Set-Cookie');assert.match(value,/^__Host-okta-desk=/);
    return value.split(';')[0];
  };
  // Initialize the very same native owner identity on every request, including local login.
  await ok('/api/format/choose',{body:{...registrationDetails(ownerEmail),format:'brew',role:'barista'}});
  assert.equal((await ok('/api/state')).viewer.is_owner,true);
  assert.equal((await call('/android/Okta-Desk-1.0.0.apk')).status,200);
  assert.equal((await call('/api/staff/applications')).status,200);

  const applicant='new.employee@example.test',password='Личная смена в кофейне';
  assert.equal((await call('/api/auth/apply',{body:{...registrationDetails(applicant),password,format:'brew',
    role:'cook',note:'Работаю на кухне, прошу доступ.'}})).status,200);
  const loginBody={email:applicant,password};
  const foreign=await call('/api/auth/login',{body:loginBody,source:'https://another.example'});
  assert.equal(foreign.status,403);assert.equal(foreign.headers.get('Set-Cookie'),null);
  const login=await call('/api/auth/login',{body:loginBody});
  assert.equal(login.status,200);const session=setCookie(login),{member_id}=await login.json();
  const pending=await ok('/api/state',{cookie:session});
  assert.notEqual(member_id,owner);assert.equal(pending.viewer.id,member_id);
  assert.equal(pending.viewer.is_owner,false);assert.equal(pending.viewer.auth_method,'email');
  assert.equal(pending.viewer.staff_access,false);
  assert.deepEqual(pending.members,[]);assert.deepEqual(pending.topics,[]);assert.deepEqual(pending.tasks,[]);
  assert.equal((await call('/api/install/android',{cookie:session})).status,403);
  assert.equal((await call('/api/staff/applications',{cookie:session})).status,403);
  const wrongSwitch=await call('/api/auth/use-sites',{cookie:session,body:{},source:'https://another.example'});
  assert.equal(wrongSwitch.status,403);assert.equal(wrongSwitch.headers.get('Set-Cookie'),null);
  assert.equal((await ok('/api/state',{cookie:session})).viewer.id,member_id);

  const logout=await call('/api/auth/logout',{cookie:session,body:{}});
  assert.equal(logout.status,200);
  const marker=setCookie(logout);assert.equal(marker,'__Host-okta-desk=signed-out');
  // Expired/revoked session, explicit logout, malformed and unknown cookie all fail closed.
  for(const cookie of [session,marker,'__Host-okta-desk=broken','__Host-okta-desk='+'a'.repeat(43)]){
    for(const path of ['/api/state','/api/install/android','/android/Okta-Desk-1.0.0.apk','/api/staff/applications']){
      assert.equal((await call(path,{cookie})).status,401,path);
    }
  }
  const restore=await call('/api/auth/use-sites',{cookie:marker,body:{}});
  assert.equal(restore.status,200);assert.match(restore.headers.get('Set-Cookie'),/^__Host-okta-desk=;.*Max-Age=0/);
  const native=(await ok('/api/state')).viewer;
  assert.equal(native.id,owner);assert.equal(native.is_owner,true);assert.equal(native.auth_method,'sites');
});
