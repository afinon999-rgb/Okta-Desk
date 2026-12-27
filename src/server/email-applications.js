import {normalizeStaffPhone,phoneWrite} from './staff-phone.js';
import {formats} from '../collections.js';
import {genders,normalizeName,validBirthDate,validFullName} from '../registration.js';
import {signupRoles} from '../roles.js';
import {ApiError,changes,check,json,pick,str} from './common.js';
import {checkAuthOrigin,checkAuthRate,consumeTokenStatement,hashPassword,inspectToken,matchesPassword,normalizeEmail,prepareToken,readAuthBody,resolveLocalSession} from './local-auth.js';
import {validateWorkplaces} from './workspaces.js';
import {queueApplicationPush} from './push.js';

const accepted={accepted:true};
const invalidLink='Ссылка больше не действует. Запросите новую.';
const ownerAddress=env=>normalizeEmail(env.TEAM_OWNER_EMAIL);
const privateProfile=(db,id)=>db.prepare(`SELECT r.*,a.email AS login_email,m.role,
  EXISTS(SELECT 1 FROM settings WHERE settings.id='owner/'||r.member_id) AS owner_marker
  FROM staff_registration r JOIN members m ON m.id=r.member_id
  LEFT JOIN local_accounts a ON a.member_id=r.member_id WHERE r.member_id=?`).bind(id).first();
const uniqueProfileEmail=`NOT EXISTS(SELECT 1 FROM staff_registration other
  WHERE lower(other.email)=lower(r.email) AND other.member_id<>r.member_id)`;
const freshSites=(req,v,email)=>v.auth_method==='sites'&&req.headers.get('oai-authenticated-user-id')===v.id&&
  normalizeEmail(req.headers.get('oai-authenticated-user-email'))===email;
const fullProfile=b=>{
  const name=normalizeName(b.full_name);
  check(validFullName(name),'Введите фамилию и имя. Отчество добавьте, если оно есть.');
  check(validBirthDate(b.birth_date),'Укажите дату рождения в прошлом или сегодня.');
  const words=name.split(' ');
  return {name,display:(words[1]+' '+words[0]).slice(0,80),gender:pick(b.gender,genders),birth:b.birth_date,
    role:pick(b.role,signupRoles),format:pick(b.format,formats),note:str(b.note,600,false)};
};
const fields=(b,allowed)=>check(Object.keys(b).every(k=>allowed.includes(k)),'Проверьте поля запроса.');

async function apply(req,env,b,email){
  fields(b,['email','password','phone','full_name','birth_date','gender','role','format','workplace','workplaces','note']);
  check(email,'Введите корректный адрес электронной почты.');
  const p=fullProfile(b),db=env.DB,now=Date.now(),phone=normalizeStaffPhone(b.phone,true);
  const {workplace,workplace_name,extra}=await validateWorkplaces(db,p.format,b);
  const signed=await resolveLocalSession(req,env);
  if(signed?.email===email){
    const credential=await db.prepare('SELECT password_hash FROM local_accounts WHERE member_id=? AND email=?')
      .bind(signed.id,email).first('password_hash');
    check(credential&&await matchesPassword(b.password,credential),'Проверьте действующий пароль.',400);
    // An owner-delivered link has established mailbox possession. Only its holder
    // may correct a previously unapproved dossier, while holding a current session.
    const [updated]=await db.batch([
      db.prepare(`UPDATE staff_registration SET full_name=?,birth_date=?,gender=?,workplace=?,workplace_name=?,extra_workplaces=?,contact_note=?,contacted_at=?,
        approval_status='pending',reclaim_at=NULL WHERE member_id=? AND email=? AND mailbox_code IS NOT NULL
        AND reclaim_at IS NOT NULL AND approval_status IN ('pending','declined')
        AND NOT EXISTS(SELECT 1 FROM board_entries WHERE id='staff-archive:'||staff_registration.member_id AND kind='staff-archive')
        AND EXISTS(SELECT 1 FROM local_accounts WHERE member_id=? AND password_hash=?)`)
        .bind(p.name,p.birth,p.gender,workplace,workplace_name,extra,p.note,now,signed.id,email,signed.id,credential),
      db.prepare('UPDATE members SET name=?,role=?,home_format=?,active_format=?,dual_access=0 WHERE changes()=1 AND id=?')
        .bind(p.display,p.role,p.format,p.format,signed.id),
      phoneWrite(db,signed.id,phone,{conditional:true})
    ]);
    return changes(updated)>0;
  }
  // Charge the same password work and return the same response for an existing address.
  const passwordHash=await hashPassword(b.password);
  if(email===ownerAddress(env))return false;
  const id='mail:'+crypto.randomUUID(),code='OD-'+crypto.randomUUID().replaceAll('-','').slice(0,12).toUpperCase();
  // The anti-collision check, identity, application and credential share one transaction.
  // A retry never creates an orphan member or writes through an existing identity.
  const [created]=await db.batch([
    db.prepare(`INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed)
      SELECT ?,?,?,?,?,?,1 WHERE NOT EXISTS(SELECT 1 FROM staff_registration WHERE lower(trim(email,char(9)||char(10)||char(13)||' '))=?)
      AND NOT EXISTS(SELECT 1 FROM local_accounts WHERE email=?)`).bind(id,p.display,p.role,now,p.format,p.format,email,email),
    db.prepare(`INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,workplace,workplace_name,extra_workplaces,contact_note,contacted_at,mailbox_code)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE changes()=1`).bind(id,email,p.name,p.birth,p.gender,workplace,workplace_name,extra,p.note,now,code),
    db.prepare(`INSERT INTO local_accounts(member_id,email,password_hash) SELECT ?,?,? WHERE changes()=1`).bind(id,email,passwordHash),
    phoneWrite(db,id,phone,{conditional:true})
  ]);
  return changes(created)>0;
}

async function recovery(db,email){
  if(!email)return false;
  const result=await db.prepare(`INSERT OR IGNORE INTO email_access_requests(member_id,purpose,email,requested_at)
    SELECT a.member_id,'reset',a.email,? FROM local_accounts a JOIN staff_registration r ON r.member_id=a.member_id
    WHERE a.email=? AND lower(r.email)=a.email AND NOT EXISTS(SELECT 1 FROM board_entries WHERE id='staff-archive:'||r.member_id AND kind='staff-archive') AND `+uniqueProfileEmail).bind(Date.now(),email).run();
  return changes(result)>0;
}

async function redeem(env,b,purpose){
  fields(b,['password','token']);
  const db=env.DB,token=await inspectToken(db,b.token,purpose);
  check(token,invalidLink);
  const grant=await db.prepare(`SELECT q.email,r.mailbox_code,r.approval_status,r.member_id FROM email_access_requests q
    JOIN staff_registration r ON r.member_id=q.member_id WHERE q.member_id=? AND q.purpose=? AND q.status='issued'
    AND q.email=lower(r.email) AND q.expires_at=? AND `+uniqueProfileEmail).bind(token.member_id,purpose,token.expires_at).first();
  check(grant,invalidLink);
  const passwordHash=await hashPassword(b.password),id=token.member_id,now=Date.now();
  // Validate current identity, request, approval and email inside the same write transaction
  // as token consumption. Changes in staff status during password hashing cannot leak access.
  const current=`EXISTS(SELECT 1 FROM email_access_requests q JOIN staff_registration r ON r.member_id=q.member_id
    WHERE q.member_id=? AND q.purpose=? AND q.status='issued' AND q.email=? AND q.email=lower(r.email)
    AND q.expires_at=? AND `+uniqueProfileEmail+(purpose==='activate'?" AND r.approval_status='approved' AND r.mailbox_code IS NULL)":')');
  const args=[id,purpose,grant.email,token.expires_at];
  const credentials=purpose==='activate'
    ?db.prepare('INSERT INTO local_accounts(member_id,email,password_hash) SELECT ?,?,? WHERE '+current).bind(id,grant.email,passwordHash,...args)
    :db.prepare('UPDATE local_accounts SET password_hash=?,version=version+1,recovery_code_hash=NULL WHERE member_id=? AND email=? AND '+current).bind(passwordHash,id,grant.email,...args);
  let results;
  try{
    results=await db.batch([consumeTokenStatement(db,token,now),credentials,
      db.prepare(`UPDATE staff_registration SET mailbox_verified_at=?,reclaim_at=CASE WHEN mailbox_code IS NOT NULL
        AND approval_status IN ('pending','declined') THEN ? ELSE NULL END WHERE member_id=? AND changes()=1`).bind(now,now,id),
      db.prepare("DELETE FROM email_access_requests WHERE member_id=? AND purpose=? AND changes()=1").bind(id,purpose)
    ]);
  }catch(err){
    if(/local_token_claim_valid|UNIQUE constraint/i.test(String(err?.message)))throw new ApiError(400,invalidLink);
    throw err;
  }
  check(changes(results[1])===1,invalidLink);
  return {ok:true,email:grant.email,...(grant.mailbox_code&&grant.approval_status!=='approved'?{reapply:true}:{})};
}

export async function emailPublicApi(req,env,ctx,action){
  const b=await readAuthBody(req),email=normalizeEmail(b.email);
  await checkAuthRate(req,env.DB,action,['auth/apply','auth/recovery'].includes(action)?email:b.token);
  if(action==='auth/activate'||action==='auth/reset')return json(await redeem(env,b,action.slice(5)));
  if(action==='auth/recovery')fields(b,['email']);
  const changed=action==='auth/recovery'?await recovery(env.DB,email):await apply(req,env,b,email);
  if(changed)await queueApplicationPush(env,new URL(req.url).origin,ctx);
  return json(accepted);
}

async function issueLink(req,env,v,id,purpose,self=false){
  check(v.is_owner,'Только владелец может выдать ссылку.',403);
  check(purpose==='activate'||purpose==='reset','Выберите назначение ссылки.');
  const db=env.DB,p=await privateProfile(db,id);
  check(p&&p.role!=='assistant','Сотрудник недоступен.',404);
  const email=normalizeEmail(p.email);
  const ownerTarget=!!p.owner_marker||email===ownerAddress(env);
  if(ownerTarget)check(v.id===id&&email===ownerAddress(env)&&freshSites(req,v,email),'Для изменения входа владельца войдите через его подтверждённый аккаунт.',403);
  if(purpose==='activate'){
    check(!p.mailbox_code&&!p.login_email&&p.approval_status==='approved','Вход уже настроен или недоступен.',409);
    if(ownerTarget)check(self,'Настройте вход в своём профиле.',403);
  }else check(p.login_email===email,'Запрос на восстановление недоступен.',409);
  const {raw,expires_at,statement}=await prepareToken(db,id,purpose,Date.now(),true);
  // This claim is recorded against a specific verified Sites member or an existing
  // credential. Reissuing replaces the single token for that member and purpose.
  const eligibility=purpose==='activate'
    ? "r.approval_status='approved' AND r.mailbox_code IS NULL AND NOT EXISTS(SELECT 1 FROM local_accounts WHERE email=? OR member_id=r.member_id)"
    : "EXISTS(SELECT 1 FROM local_accounts a WHERE a.member_id=r.member_id AND a.email=?) AND EXISTS(SELECT 1 FROM email_access_requests q WHERE q.member_id=r.member_id AND q.purpose='reset')";
  const [issued]=await db.batch([
    db.prepare(`INSERT INTO email_access_requests(member_id,purpose,email,status,requested_at,expires_at)
      SELECT r.member_id,?,?,'issued',?,? FROM staff_registration r WHERE member_id=? AND lower(r.email)=?
      AND `+uniqueProfileEmail+' AND '+eligibility+`
      ON CONFLICT(member_id,purpose) DO UPDATE SET status='issued',email=excluded.email,expires_at=excluded.expires_at`)
      .bind(purpose,email,Date.now(),expires_at,id,email,email),
    statement
  ]);
  check(changes(issued)===1,'Запрос отсутствует или адрес уже используется.',409);
  return {email,url:new URL('/#'+purpose+'/'+raw,req.url).href,expires_at,purpose};
}

export async function emailStaffApi(req,env,ctx,v,action,b){
  checkAuthOrigin(req);
  const db=env.DB;
  if(action==='staff/email-self'){
    fields(b,[]);
    await checkAuthRate(req,db,action,v.id);
    const p=await privateProfile(db,v.id),email=normalizeEmail(p?.email);
    check(p?.approval_status==='approved'&&email&&freshSites(req,v,email),'Откройте настройки из своего прежнего аккаунта.',403);
    check(!p.login_email,'Вход по почте уже настроен.',409);
    if(v.is_owner)return issueLink(req,env,v,v.id,'activate',true);
    const result=await db.prepare(`INSERT OR IGNORE INTO email_access_requests(member_id,purpose,email,requested_at)
      SELECT r.member_id,'activate',?,? FROM staff_registration r WHERE r.member_id=? AND lower(email)=? AND `+uniqueProfileEmail)
      .bind(email,Date.now(),v.id,email).run();
    if(changes(result))await queueApplicationPush(env,new URL(req.url).origin,ctx);
    return {requested:true,email};
  }
  check(v.is_owner,'Только владелец может управлять доступом.',403);
  fields(b,['id','purpose']);
  const id=str(b.id,120),purpose=pick(b.purpose,{reset:1,activate:1});
  if(action==='staff/email-link'){
    await checkAuthRate(req,db,action,id);
    return issueLink(req,env,v,id,purpose);
  }
  check(action==='staff/email-dismiss','Маршрут не найден.',404);
  await db.batch([
    db.prepare('DELETE FROM email_access_requests WHERE member_id=? AND purpose=?').bind(id,purpose),
    db.prepare('DELETE FROM local_auth_tokens WHERE member_id=? AND purpose=?').bind(id,purpose)
  ]);
  return {ok:true};
}
