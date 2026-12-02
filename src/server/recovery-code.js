import {check,json,sha256} from './common.js';
import {activeCredentialSession,checkAuthRate,credentialSessionDigest,hashPassword,matchesPassword,normalizeEmail,readAuthBody,revokePriorCredentials} from './local-auth.js';

const invalid='Адрес или резервный код неверен. Проверьте данные или запросите помощь владельца.';
const randomHex=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
const digestCode=(id,version,owner,salt,code)=>sha256(JSON.stringify(['okta-desk:password-recovery:v1',id,version,owner,salt,code]));
function formattedCode(value){
  if(typeof value!=='string'||value.length>96)return '';
  const code=value.replace(/[\s-]/g,'');
  return /^[A-Fa-f0-9]{32}$/.test(code)?code.toUpperCase():'';
}
function sameDigest(left,right){
  if(right.length!==left.length)return false;
  let difference=0;
  for(let i=0;i<left.length;i++)difference|=left.charCodeAt(i)^right.charCodeAt(i);
  return difference===0;
}
export async function issuePersonalRecoveryCode(req,env,viewer){
  const b=await readAuthBody(req,2048),db=env.DB,id=viewer.id;
  check(req.headers.get('X-Okta-Account')===id,'Аккаунт изменился. Откройте настройки заново.',409);
  check(viewer.staff_access,'Резервный код доступен после одобрения заявки.',403);
  check(Object.keys(b).every(k=>k==='current_password'),'Передайте только действующий пароль.');
  await checkAuthRate(req,db,'recovery-code',id);
  const credentials=await db.prepare(`SELECT a.*,EXISTS(SELECT 1 FROM settings WHERE settings.id='owner/'||a.member_id) owner_marker
    FROM local_accounts a JOIN staff_registration r ON r.member_id=a.member_id
    WHERE a.member_id=? AND a.email=lower(r.email) AND r.approval_status='approved'`).bind(id).first();
  check(credentials,'Сначала настройте вход по почте в Okta-Desk.',409);
  const {email,version,password_hash,recovery_code_hash}=credentials,ownerEmail=normalizeEmail(env.TEAM_OWNER_EMAIL);
  const protectedOwner=Boolean(viewer.is_owner||credentials.owner_marker||email===ownerEmail);
  if(protectedOwner)check(viewer.is_owner&&viewer.auth_method==='sites'&&email===ownerEmail,
    'Для выпуска кода владельца войдите через свой аккаунт ChatGPT.',403);
  const session=await credentialSessionDigest(req,viewer,email);
  check(await matchesPassword(b.current_password,password_hash),'Действующий пароль введён неверно.');
  const code=randomHex().toUpperCase(),salt=randomHex();
  const stored=salt+'$'+await digestCode(id,version,protectedOwner,salt,code);
  const active=session?' AND '+activeCredentialSession:'';
  const saved=await db.prepare(`UPDATE local_accounts SET recovery_code_hash=?
    WHERE member_id=? AND email=? AND version=? AND password_hash=? AND recovery_code_hash IS ?
    AND EXISTS(SELECT 1 FROM staff_registration r WHERE r.member_id=local_accounts.member_id
      AND r.approval_status='approved' AND lower(r.email)=local_accounts.email)
    AND (? OR NOT EXISTS(SELECT 1 FROM settings WHERE settings.id='owner/'||local_accounts.member_id))`+active)
    .bind(stored,id,email,version,password_hash,recovery_code_hash,protectedOwner?1:0,...(session?[session,Date.now()]:[])).run();
  check(saved.meta.changes===1,'Данные аккаунта изменились. Откройте настройки заново.',409);
  return json({code:code.match(/.{4}/g).join('-')});
}

export async function recoverWithCode(req,env){
  const b=await readAuthBody(req,4096),db=env.DB,email=normalizeEmail(b.email),code=formattedCode(b.code);
  await checkAuthRate(req,db,'recover-code',email);
  check(Object.keys(b).every(k=>['email','code','new_password'].includes(k)),'Проверьте поля формы.');
  const a=await db.prepare(`SELECT member_id,version,recovery_code_hash,
    EXISTS(SELECT 1 FROM settings WHERE id='owner/'||a.member_id) owner_marker FROM local_accounts a WHERE email=?`).bind(email).first();
  const ownerEmail=email!==''&&email===normalizeEmail(env.TEAM_OWNER_EMAIL),owner=Boolean(ownerEmail||a?.owner_marker);
  const [salt,expected]=/^[a-f0-9]{32}\$[a-f0-9]{64}$/.test(a?.recovery_code_hash||'')
    ?a.recovery_code_hash.split('$'):['0'.repeat(32),'0'.repeat(64)];
  const actual=await digestCode(a?.member_id||'',a?.version||0,owner,salt,code);
  check(sameDigest(actual,expected)&&a&&email&&code,invalid);
  const newHash=await hashPassword(b.new_password),id=a.member_id,version=a.version+1;
  // Consume exactly the issued code before revoking prior devices and mail links.
  // Reissue, account deletion or a concurrent reset makes this write a no-op.
  const [changed]=await db.batch([db.prepare(`UPDATE local_accounts SET password_hash=?,version=?,recovery_code_hash=NULL
    WHERE member_id=? AND email=? AND version=? AND recovery_code_hash=?
    AND (? OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||local_accounts.member_id))=?`)
    .bind(newHash,version,id,email,a.version,a.recovery_code_hash,Number(ownerEmail),Number(owner)),
    ...revokePriorCredentials(db,id,version,newHash)]);
  check(changed.meta.changes===1,invalid);
  return json({email});
}
