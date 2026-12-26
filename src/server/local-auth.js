import {passwordLengthError,validPassword} from '../password-policy.js';
import {ApiError,check,json,sha256} from './common.js';

const utf8=new TextEncoder();
const cookieName='__Host-okta-desk';
const sessionMs=30*86400000;
// Retain the local-mode preference beyond the server-side 30-day session lease.
const modeCookieSeconds=365*86400;
const tokenMs={activate:86400000,reset:1800000};
const kdfTag='pbkdf2-sha512-3x100000-v1';
const emptyHash='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const dummyHash=kdfTag+'$'+emptyHash+'$'+emptyHash;

const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const decode=text=>Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
const randomToken=()=>encode(crypto.getRandomValues(new Uint8Array(32)));
const tokenShape=raw=>typeof raw==='string'&&/^[A-Za-z0-9_-]{43}$/.test(raw);

export function normalizeEmail(value){
  if(typeof value!=='string'||value.length>320)return '';
  const email=value.trim().toLowerCase();
  if(email.length>254||!/^([^\s@\x00-\x1f\x7f]{1,64})@([^\s@\x00-\x1f\x7f]+)$/.test(email))return '';
  const [local,domain]=email.split('@');
  if(local.startsWith('.')||local.endsWith('.')||local.includes('..')||
    !domain.includes('.')||domain.split('.').some(label=>!/^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u.test(label)))return '';
  return email;
}
async function derive(password,salt){
  // Each native invocation stays within workerd's PBKDF2 limit. Stages are serial,
  // domain-separated and intermediate keys are never stored.
  let key=utf8.encode(password);
  const stageSalt=new Uint8Array(salt.length+1);stageSalt.set(salt);
  for(let stage=1;stage<=3;stage++){
    stageSalt[salt.length]=stage;
    const material=await crypto.subtle.importKey('raw',key,'PBKDF2',false,['deriveBits']);
    key=new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-512',iterations:100000,salt:stageSalt},material,256));
  }
  return key;
}
export async function hashPassword(password){
  check(validPassword(password),passwordLengthError);
  const salt=crypto.getRandomValues(new Uint8Array(32));
  return kdfTag+'$'+encode(salt)+'$'+encode(await derive(password,salt));
}
export function equalCredentialBytes(left,right){
  if(left.byteLength!==right.byteLength)return false;
  if(typeof crypto.subtle.timingSafeEqual==='function')return crypto.subtle.timingSafeEqual(left,right);
  // The REG.RU adapter and local tests run on Node 24. Workers supplies the Web Crypto extension above.
  return globalThis.process.getBuiltinModule('node:crypto').timingSafeEqual(left,right);
}
export async function matchesPassword(password,stored){
  const valid=validPassword(password);
  const [tag,salt,digest]=String(stored).split('$');
  const supported=tag===kdfTag&&tokenShape(salt)&&tokenShape(digest);
  const actual=await derive(valid?password:'invalid credential attempt',decode(supported?salt:emptyHash));
  const expected=decode(supported?digest:emptyHash);
  const matches=equalCredentialBytes(actual,expected);
  return valid&&supported&&matches;
}

export async function hasLocalLogin(db,memberId){
  return !!await db.prepare('SELECT 1 AS present FROM local_accounts WHERE member_id=?').bind(memberId).first('present');
}
function cookie(value,seconds){
  return cookieName+'='+value+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+seconds;
}
export const signedOutCookie=()=>cookie('signed-out',modeCookieSeconds);
function modeCookies(req){
  return (req.headers.get('Cookie')||'').split(';').map(part=>part.trim())
    .filter(part=>part.startsWith(cookieName+'='));
}
export const hasLocalSessionCookie=req=>modeCookies(req).length>0;
function cookieToken(req){
  const entries=modeCookies(req);
  if(entries.length!==1)return null;
  const value=entries[0].slice(cookieName.length+1);
  return tokenShape(value)?value:null;
}
export async function createSession(db,memberId,version,now=Date.now()){
  const raw=randomToken(),digest=await sha256(raw);
  const [created]=await db.batch([
    db.prepare(`INSERT INTO local_sessions(digest,member_id,version,created_at,expires_at)
      SELECT ?,member_id,version,?,? FROM local_accounts WHERE member_id=? AND version=?
      AND NOT EXISTS(SELECT 1 FROM members WHERE id=member_id AND role='removed')`)
      .bind(digest,now,now+sessionMs,memberId,version),
    db.prepare(`DELETE FROM local_sessions WHERE member_id=? AND (expires_at<=? OR version<>(
      SELECT version FROM local_accounts WHERE member_id=?))`).bind(memberId,now,memberId),
    db.prepare(`DELETE FROM local_sessions WHERE member_id=? AND digest NOT IN (
      SELECT digest FROM local_sessions WHERE member_id=? ORDER BY created_at DESC,rowid DESC LIMIT 8)`).bind(memberId,memberId)
  ]);
  check(created.meta.changes===1,'Данные входа изменились. Войдите снова.',409);
  return cookie(raw,modeCookieSeconds);
}
export async function localSessionDigest(req){
  const raw=cookieToken(req);
  return raw?sha256(raw):null;
}
// Both native session resolution and workspace authorization use the same revocation/expiry checks.
export const sessionJoins='FROM local_sessions s JOIN local_accounts a ON a.member_id=s.member_id AND a.version=s.version JOIN members ON members.id=a.member_id';
export const currentSession='s.digest=? AND s.expires_at>?';
export async function resolveLocalSession(req,env,now=Date.now()){
  const digest=await localSessionDigest(req);
  if(!digest)return null;
  return env.DB.prepare(`SELECT a.member_id AS id,a.email,members.name ${sessionJoins} WHERE ${currentSession}`).bind(digest,now).first();
}
export async function prepareToken(db,memberId,purpose,now=Date.now(),afterChange=false){
  if(!Object.hasOwn(tokenMs,purpose))throw new Error('Unknown local token purpose');
  const raw=randomToken(),expires_at=now+tokenMs[purpose],digest=await sha256(raw);
  const statement=db.prepare(`INSERT INTO local_auth_tokens(member_id,purpose,digest,expires_at,consumed_at)
    SELECT ?,?,?,?,0 WHERE ${afterChange?'changes()=1':'1'}
    ON CONFLICT(member_id,purpose) DO UPDATE SET digest=excluded.digest,
    expires_at=excluded.expires_at,consumed_at=0`).bind(memberId,purpose,digest,expires_at);
  return {raw,expires_at,statement};
}
export async function issueToken(db,memberId,purpose,now=Date.now()){
  const token=await prepareToken(db,memberId,purpose,now);
  await token.statement.run();
  return token.raw;
}
export async function inspectToken(db,raw,purpose,now=Date.now()){
  if(!tokenShape(raw)||!Object.hasOwn(tokenMs,purpose))return null;
  return db.prepare(`SELECT member_id,purpose,digest,expires_at FROM local_auth_tokens
    WHERE digest=? AND purpose=? AND consumed_at=0 AND expires_at>?`).bind(await sha256(raw),purpose,now).first();
}
export function consumeTokenStatement(db,token,now=Date.now()){
  // A stale/deleted claim must roll back *every* following mutation in the D1 batch.
  // The CHECK applies on both INSERT and UPDATE, including when the token row vanished.
  return db.prepare(`INSERT INTO local_auth_tokens(member_id,purpose,digest,expires_at,consumed_at)
    VALUES(?,?,?,?,CASE WHEN EXISTS(SELECT 1 FROM local_auth_tokens
      WHERE member_id=? AND purpose=? AND digest=? AND expires_at>? AND consumed_at=0) THEN ? ELSE -1 END)
    ON CONFLICT(member_id,purpose) DO UPDATE SET consumed_at=excluded.consumed_at`)
    .bind(token.member_id,token.purpose,token.digest,token.expires_at,token.member_id,token.purpose,token.digest,now,now);
}
export const invalidateAuthTokensStatement=(db,id,now=Date.now())=>
  db.prepare('UPDATE local_auth_tokens SET consumed_at=? WHERE member_id=? AND consumed_at=0').bind(now,id);

// Per-action fixed windows. Checks and increments are one transaction. Rejected IP/target
// buckets cannot allocate new records or exhaust the global allowance for other employees.
const ratePolicy={
  'push-test':{minutes:0.5,global:120,ip:50,target:1},
  login:{minutes:10,global:360,ip:80,target:8},
  apply:{minutes:60,global:240,ip:50,target:4},
  recovery:{minutes:60,global:180,ip:35,target:3},
  activate:{minutes:10,global:160,ip:32,target:8},
  reset:{minutes:10,global:160,ip:32,target:8},
  password:{minutes:15,global:180,ip:40,target:6},
  'recovery-code':{minutes:15,global:120,ip:30,target:5},
  'recover-code':{minutes:15,global:180,ip:35,target:6},
  'email-link':{minutes:60,global:200,ip:100,target:8},
  'email-self':{minutes:60,global:120,ip:35,target:6}
};
function networkKey(req){
  // Cloudflare overwrites CF-Connecting-IP at its edge. Do not trust X-Forwarded-For.
  const ip=req.headers.get('CF-Connecting-IP')||'';
  if(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)&&ip.split('.').every(n=>Number(n)<=255))return ip;
  if(ip.includes(':')&&/^[a-fA-F0-9:.]{2,45}$/.test(ip)){
    try{
      const normalized=new URL('https://['+ip+']/').hostname.slice(1,-1);
      const [prefix,suffix]=normalized.split('::'),head=prefix?prefix.split(':'):[],tail=suffix?suffix.split(':'):[];
      return [...head,...Array(8-head.length-tail.length).fill('0'),...tail].slice(0,4).join(':')+'/64';
    }catch{}
  }
  return 'unavailable';
}
export async function checkAuthRate(req,db,action,key='',now=Date.now()){
  const name=action.split('/').at(-1),p=ratePolicy[name];
  if(!p)throw new Error('Unknown auth rate policy');
  const duration=p.minutes*60000,until=now+duration;
  const prefix='auth/'+name+'/',g=prefix+'global',stamp=randomToken();
  const [ip,target]=await Promise.all([sha256(prefix+'network/'+networkKey(req)),
    sha256(prefix+'target/'+String(key??'').trim().slice(0,320))]);
  const first=db.prepare(`INSERT INTO local_auth_rates(bucket,hits,until_at,stamp)
    SELECT ?,1,?,? WHERE NOT EXISTS (SELECT 1 FROM local_auth_rates WHERE until_at>?
      AND ((bucket=? AND hits>=?) OR (bucket=? AND hits>=?)))
    ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN until_at<=? THEN 1 ELSE hits+1 END,
      until_at=CASE WHEN until_at<=? THEN excluded.until_at ELSE until_at END,stamp=excluded.stamp
      WHERE until_at<=? OR hits<?`).bind(g,until,stamp,now,ip,p.ip,target,p.target,now,now,now,p.global);
  const increment=bucket=>db.prepare(`INSERT INTO local_auth_rates(bucket,hits,until_at,stamp)
    SELECT ?,1,?,'' WHERE EXISTS(SELECT 1 FROM local_auth_rates WHERE bucket=? AND stamp=?)
    ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN until_at<=? THEN 1 ELSE hits+1 END,
      until_at=CASE WHEN until_at<=? THEN excluded.until_at ELSE until_at END`).bind(bucket,until,g,stamp,now,now);
  const [result]=await db.batch([first,increment(ip),increment(target),
    db.prepare('DELETE FROM local_auth_rates WHERE bucket IN (SELECT bucket FROM local_auth_rates WHERE until_at<=? LIMIT 16)').bind(now-86400000)
  ]);
  check(result.meta.changes===1,'Слишком много попыток. Попробуйте позже.',429);
}
export function checkAuthOrigin(req){
  check(req.method==='POST','Метод не поддерживается.',405);
  const origin=req.headers.get('Origin'),sameSite=req.headers.get('Sec-Fetch-Site');
  check(origin?origin===new URL(req.url).origin:sameSite==='same-origin','Откройте приложение в своём браузере.',403);
  check(req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()==='application/json','Требуется JSON.',415);
}
export async function readAuthBody(req,max=8192){
  checkAuthOrigin(req);
  check(!(Number(req.headers.get('Content-Length'))>max),'Форма слишком велика.',413);
  const reader=req.body?.getReader();check(reader,'Заполните форму.');
  const parts=[];let length=0;
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      length+=value.byteLength;
      if(length>max){await reader.cancel();throw new ApiError(413,'Форма слишком велика.');}
      parts.push(value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(length);let offset=0;
  for(const part of parts){bytes.set(part,offset);offset+=part.length;}
  let body;try{body=JSON.parse(new TextDecoder().decode(bytes));}catch{throw new ApiError(400,'Не удалось прочитать форму.');}
  check(body&&typeof body==='object'&&!Array.isArray(body),'Не удалось прочитать форму.');
  return body;
}
export async function credentialSessionDigest(req,viewer,email){
  if(viewer.auth_method==='email'){
    const raw=cookieToken(req);
    check(raw,'Войдите в аккаунт снова.',401);
    return sha256(raw);
  }
  check(viewer.auth_method==='sites'&&req.headers.get('oai-authenticated-user-id')===viewer.id&&
    normalizeEmail(req.headers.get('oai-authenticated-user-email'))===email,'Войдите с почтой этого аккаунта Okta-Desk.',403);
  return null;
}
export const activeCredentialSession=`EXISTS(SELECT 1 FROM local_sessions s WHERE s.member_id=local_accounts.member_id
  AND s.version=local_accounts.version AND s.digest=? AND s.expires_at>?)`;
export function revokePriorCredentials(db,id,version,newHash){
  // The new salted credential identifies this specific write. A concurrent losing
  // request cannot revoke the winner's devices or a subsequently requested reset.
  const won='EXISTS(SELECT 1 FROM local_accounts WHERE member_id=? AND version=? AND password_hash=?)';
  const guard=[id,version,newHash];
  return [
    db.prepare('DELETE FROM local_sessions WHERE member_id=? AND version<>? AND '+won).bind(id,version,...guard),
    db.prepare('DELETE FROM local_auth_tokens WHERE member_id=? AND '+won).bind(id,...guard),
    db.prepare('DELETE FROM email_access_requests WHERE member_id=? AND '+won).bind(id,...guard)
  ];
}
export async function changePassword(req,env,viewer){
  const body=await readAuthBody(req,4096),id=viewer.id,db=env.DB;
  check(req.headers.get('X-Okta-Account')===id,'Аккаунт изменился. Откройте настройки заново.',409);
  check(Object.keys(body).every(k=>k==='current_password'||k==='new_password'),'Проверьте поля формы.');
  await checkAuthRate(req,db,'password',id);
  const account=await db.prepare('SELECT email,password_hash,version FROM local_accounts WHERE member_id=?').bind(id).first();
  check(account,'Сначала настройте вход по почте в Okta-Desk.',409);
  const oldDigest=await credentialSessionDigest(req,viewer,account.email),local=oldDigest!==null;
  check(validPassword(body.new_password),passwordLengthError);
  check(body.new_password!==body.current_password,'Выберите другой новый пароль.');
  check(await matchesPassword(body.current_password,account.password_hash),'Действующий пароль введён неверно.');
  const newHash=await hashPassword(body.new_password),version=account.version+1;
  const nextToken=local?randomToken():null;
  const newDigest=local?await sha256(nextToken):null;
  const now=Date.now();
  // A session can expire, be revoked or use an earlier password while the KDF runs.
  // Recheck the exact credential and caller's session when committing the rotation.
  const active=local?' AND '+activeCredentialSession:'';
  const changed=db.prepare(`UPDATE local_accounts SET password_hash=?,version=?,recovery_code_hash=NULL
    WHERE member_id=? AND version=? AND password_hash=?`+active)
    .bind(newHash,version,id,account.version,account.password_hash,...(local?[oldDigest,now]:[]));
  const [write]=await db.batch([changed,
    ...(local?[db.prepare(`UPDATE local_sessions SET digest=?,version=?,created_at=?,expires_at=?
      WHERE digest=? AND member_id=? AND changes()=1`).bind(newDigest,version,now,now+sessionMs,oldDigest,id)]:[]),
    ...revokePriorCredentials(db,id,version,newHash)
  ]);
  check(write.meta.changes===1,'Данные входа изменились. Откройте настройки заново.',409);
  const result=json({changed:true});
  if(local)result.headers.set('Set-Cookie',cookie(nextToken,modeCookieSeconds));
  return result;
}
export async function localAuthEndpoint(req,env,path){
  try{
    const body=await readAuthBody(req);
    if(path==='auth/logout'||path==='auth/use-sites'){
      const raw=cookieToken(req);
      if(raw)await env.DB.prepare('DELETE FROM local_sessions WHERE digest=?').bind(await sha256(raw)).run();
      const reply=json({ok:true});reply.headers.set('Set-Cookie',path==='auth/logout'?signedOutCookie():cookie('',0));return reply;
    }
    check(path==='auth/login','Запрос не найден.',404);
    const email=normalizeEmail(body.email);
    await checkAuthRate(req,env.DB,'login',email);
    const account=email?await env.DB.prepare('SELECT member_id,password_hash,version FROM local_accounts WHERE email=?').bind(email).first():null;
    const matches=await matchesPassword(body.password,account?.password_hash??dummyHash);
    check(account&&matches,'Не удалось войти. Проверьте почту и пароль.',401);
    const reply=json({ok:true,member_id:account.member_id});
    reply.headers.set('Set-Cookie',await createSession(env.DB,account.member_id,account.version));
    return reply;
  }catch(e){
    if(e instanceof ApiError)return json({error:e.message},e.status);
    return json({error:'Сервис входа временно недоступен. Попробуйте позже.'},503);
  }
}
