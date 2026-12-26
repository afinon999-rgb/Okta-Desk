import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {hashPassword,createSession,inspectToken,issueToken,matchesPassword} from '../src/server/local-auth.js';
import {registrationDetails} from './registration-fixture.mjs';

const origin='https://recovery.test',password='Длинная фраза от тестового аккаунта',nextPassword='Вторая длинная фраза с другим словом';
async function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@recovery.test'},hash=await hashPassword(password);
  t.after(()=>DB.close());
  const native=id=>({'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@recovery.test'});
  const req=(path,body,headers={})=>handleApi(new Request(origin+'/api/'+path,{method:body===undefined?'GET':'POST',
    headers:{Origin:origin,'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)}),env);
  const ok=async(path,body,headers)=>{const r=await req(path,body,headers);assert.equal(r.status,200,await r.clone().text());return r.json();};
  async function add(id,{approved=true,local=true}={}){
    await ok('format/choose',{...registrationDetails(id+'@recovery.test'),role:'barista',format:'brew'},native(id));
    if(approved)await DB.prepare("UPDATE staff_registration SET approval_status='approved' WHERE member_id=?").bind(id).run();
    if(local)await DB.prepare('INSERT INTO local_accounts(member_id,email,password_hash) VALUES(?,?,?)').bind(id,id+'@recovery.test',hash).run();
  }
  const ticket=async(id,v=1)=>({Cookie:(await createSession(DB,id,v)).split(';')[0]});
  const issue=(id,headers,body={current_password:password})=>req('account/recovery-code',body,{'X-Okta-Account':id,...headers});
  const getCode=async(id,headers,secret=password)=>{const r=await issue(id,headers,{current_password:secret});assert.equal(r.status,200,await r.clone().text());return (await r.json()).code;};
  const recover=(id,code,headers={},pw=nextPassword)=>req('auth/recover-code',{email:id+'@recovery.test',code,new_password:pw},headers);
  return {DB,env,native,req,ok,add,ticket,issue,getCode,recover};
}

test('web-v70 passwords and previously issued one-use recovery codes remain valid',async t=>{
  const {DB,add,req,ok,recover}=await fixture(t);
  const id='legacy-staff',email=id+'@recovery.test';
  await add(id);
  // Generated for this synthetic account by the published web-v70 credential handlers.
  const hash='pbkdf2-sha512-3x100000-v1$FtmPtsOm38lpu9ks7fBMr18270xGF6S3UNE-S4y5C44$HtbCakGxamY98AQpN1ZGERNmsFiv-v92n5-73wNIBQY';
  const stored='854e3d97cdb9aae540617c67595187a8$2995bf8c219a69e0b0937eec39921057c0f044322bc6aa7e5453a8c572e7a5e2';
  const code='BB34-F7ED-BB84-2F71-3024-C6BF-757C-D38A';
  await DB.prepare('UPDATE local_accounts SET password_hash=?, recovery_code_hash=? WHERE member_id=?')
    .bind(hash,stored,id).run();
  assert.equal((await req('auth/login',{email,password:nextPassword})).status,401);
  await ok('auth/login',{email,password});
  assert.equal((await recover(id,'0'.repeat(32))).status,400);
  assert.equal((await recover(id,code)).status,200);
  assert.equal((await recover(id,code)).status,400);
  await ok('auth/login',{email,password:nextPassword});
});

test('backup code is only displayed once, reissue supersedes it; recovery revokes every old session/link without logging in or changing approval',async t=>{
  const {DB,add,native,ticket,getCode,recover,ok,req}=await fixture(t);
  await add('owner');await add('barista');
  const current=await ticket('barista'),another=await ticket('barista');
  const code1=await getCode('barista',current),code=await getCode('barista',native('barista'));
  assert.match(code,/^(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/);assert.notEqual(code1,code);
  const stored=await DB.prepare("SELECT recovery_code_hash h FROM local_accounts WHERE member_id='barista'").first('h');
  assert.match(stored,/^[a-f0-9]{32}\$[a-f0-9]{64}$/);
  assert(!(await ok('state',undefined,current)).viewer.recovery_code_hash);
  assert(!stored.includes(code.replaceAll('-','').toLowerCase()));
  const rejected=await recover('barista',code1),unknown=await recover('missing',code);
  assert.equal(rejected.status,400);assert.deepEqual(await rejected.json(),await unknown.json());
  assert.equal((await recover('barista',code,{},'bad')).status,400);
  await ok('auth/recovery',{email:'barista@recovery.test'});
  const link=await ok('staff/email-link',{id:'barista',purpose:'reset'},native('owner'));
  const token=new URL(link.url).hash.split('/').at(-1);
  // Possession of the code recovers the indicated email, even with a different ambient login.
  const ambient=await ticket('owner');
  const recovered=await recover('barista',code.toLowerCase().replaceAll('-',' '),ambient);
  assert.equal(recovered.status,200,await recovered.clone().text());assert.deepEqual(await recovered.json(),{email:'barista@recovery.test'});
  assert.equal(recovered.headers.get('Set-Cookie'),null);
  assert.equal((await ok('state',undefined,ambient)).viewer.id,'owner');
  for(const headers of [current,another])assert.equal((await req('state',undefined,headers)).status,401);
  assert.equal((await recover('barista',code)).status,400);
  assert.equal(await inspectToken(DB,token,'reset'),null);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM email_access_requests WHERE member_id='barista'").first('n'),0);
  const registration=await DB.prepare("SELECT approval_status,mailbox_verified_at,reclaim_at FROM staff_registration WHERE member_id='barista'").first();
  assert.deepEqual({...registration},{approval_status:'approved',mailbox_verified_at:null,reclaim_at:null});
  const login=await ok('auth/login',{email:'barista@recovery.test',password:nextPassword});
  assert.equal(login.member_id,'barista');
});
test('issuance requires approved linked credentials and current password, owner additionally needs verified native owner session',async t=>{
  const {add,native,ticket,issue,getCode,recover,req,DB}=await fixture(t);
  await add('owner');await add('staff');await add('pending',{approved:false});await add('unlinked',{local:false});
  const current=await ticket('staff'),ownerLocal=await ticket('owner');
  assert.equal((await issue('owner',{...native('owner'),...ownerLocal})).status,403);
  assert.equal((await issue('pending',await ticket('pending'))).status,403);
  assert.equal((await issue('unlinked',native('unlinked'))).status,409);
  assert.equal((await issue('staff',current,{current_password:nextPassword})).status,400);
  assert.equal((await issue('owner',current)).status,409);
  assert.equal((await issue('staff',{...current,Origin:'https://untrusted.test'})).status,403);
  assert.equal((await req('account/recovery-code',{current_password:password},current)).status,409);
  assert.equal((await req('account/recovery-code',undefined,current)).status,405);
  assert.equal((await issue('owner',{...native('owner'),'oai-authenticated-user-email':'other@recovery.test'})).status,403);
  const code=await getCode('owner',native('owner'));
  assert.equal((await recover('owner',code)).status,200);
  const ordinary=await getCode('staff',current);
  // A code issued before promotion cannot recover a subsequently protected identity.
  await DB.prepare("INSERT INTO settings(id) VALUES('owner/staff')").run();
  assert.equal((await recover('staff',ordinary)).status,400);
});
test('competing code issuance and consumption permit one winner, preserve winning password and reject replay',async t=>{
  const {DB,add,ticket,issue,recover}=await fixture(t);await add('chef');
  const current=await ticket('chef');
  const issued=await Promise.all([issue('chef',current),issue('chef',current)]);
  assert.deepEqual(issued.map(r=>r.status).sort(),[200,409]);
  const code=(await issued.find(r=>r.ok).json()).code,alternate='Дополнительный вариант пароля';
  const resets=await Promise.all([recover('chef',code),recover('chef',code,{},alternate)]);
  assert.deepEqual(resets.map(r=>r.status).sort(),[200,400]);
  const row=await DB.prepare("SELECT * FROM local_accounts WHERE member_id='chef'").first();
  assert.equal(row.recovery_code_hash,null);assert.equal(row.version,2);
  assert(await matchesPassword(resets[0].ok?nextPassword:alternate,row.password_hash));
});
test('authenticated password changes, emailed resets and account removal render earlier reserve codes unusable',async t=>{
  const {add,native,ticket,getCode,req,ok,recover,DB}=await fixture(t);
  await add('staff');await add('owner');
  const current=await ticket('staff'),first=await getCode('staff',current);
  const changed=await req('account/password',{current_password:password,new_password:nextPassword},{...current,'X-Okta-Account':'staff'});
  assert.equal(changed.status,200);assert.equal((await recover('staff',first)).status,400);
  const second=await getCode('staff',native('staff'),nextPassword);
  await ok('auth/recovery',{email:'staff@recovery.test'});
  const link=await ok('staff/email-link',{id:'staff',purpose:'reset'},native('owner'));
  await ok('auth/reset',{token:new URL(link.url).hash.split('/').at(-1),password});
  assert.equal((await recover('staff',second)).status,400);
  const third=await getCode('staff',native('staff'));
  await ok('account/delete',{id:'staff',confirm:true},native('owner'));
  assert.equal((await recover('staff',third)).status,400);
  assert.deepEqual({...await DB.prepare("SELECT recovery_code_hash FROM local_accounts WHERE member_id='staff'").first()},{recovery_code_hash:null});
});
test('an expired or revoked issuing session cannot replace a backup code; invalid attempts are bounded and generic',async t=>{
  const {DB,env,add,issue,ticket,req}=await fixture(t);await add('staff');
  const current=await ticket('staff'),original=env.DB;
  let revoked=false;
  env.DB={...original,prepare(sql){
    if(!revoked&&sql.startsWith('UPDATE local_accounts SET recovery_code_hash=')){
      revoked=true;DB.prepare("DELETE FROM local_sessions WHERE member_id='staff'").execute();
    }
    return DB.prepare(sql);
  }};
  assert.equal((await issue('staff',current)).status,409);assert(revoked);
  assert.equal(await DB.prepare('SELECT recovery_code_hash h FROM local_accounts').first('h'),null);
  const invalid={email:'missing@recovery.test',code:'0000-0000',new_password:nextPassword};
  assert.equal((await req('auth/recover-code',invalid,{Origin:'https://untrusted.test'})).status,403);
  assert.equal((await req('auth/recover-code',{...invalid,code:'A'.repeat(4200)})).status,413);
  for(let i=0;i<6;i++)assert.equal((await req('auth/recover-code',invalid)).status,400);
  assert.equal((await req('auth/recover-code',invalid)).status,429);
  assert.equal((await req('auth/recover-code',undefined)).status,405);
});
