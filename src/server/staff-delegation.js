import {check,list,str} from './common.js';
import {rublesToCents} from './payroll-manual.js';
export const delegationRoles=['manager','kitchenChef','barChef','sousChef'];
const scopes=['profiles','payroll'];
const marker=(scope,role,id)=>'staff-grant/brew/'+scope+'/'+role+'/'+id;
export const grantSql=scope=>`EXISTS(SELECT 1 FROM members gm JOIN staff_registration gr ON gr.member_id=gm.id JOIN settings gs ON gs.id='staff-grant/brew/${scope}/'||gm.role||'/'||gm.id WHERE gm.id=? AND gm.home_format='brew' AND gm.active_format='brew' AND gm.role IN ('manager','kitchenChef','barChef','sousChef') AND gr.approval_status='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||gm.id))`;
export async function staffGrants(db,v){
  if(!v.staff_access||v.is_owner||v.active_format!=='brew')return {profile_grant:false,payroll_grant:false};
  const row=await db.prepare(`SELECT ${grantSql('profiles')} profile_grant,${grantSql('payroll')} payroll_grant`).bind(v.id,v.id).first();
  return Object.fromEntries(Object.entries(row).map(([k,val])=>[k,Boolean(val)]));
}
export function revokeGrants(db,id){return db.prepare("DELETE FROM settings WHERE id IN (SELECT 'staff-grant/brew/'||s.value||'/'||r.value||'/'||? FROM json_each(?) s CROSS JOIN json_each(?) r) AND changes()=1").bind(id,JSON.stringify(scopes),JSON.stringify(delegationRoles));}
const eligible="m.home_format='brew' AND m.role IN ('manager','kitchenChef','barChef','sousChef') AND r.approval_status='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)";
export async function profileExtras(db,v,id){
  check((v.is_owner||v.payroll_grant)&&v.active_format==='brew','Полномочия доступны владельцу Окта-Брю.',403);
  const person=await db.prepare(`SELECT m.id,m.name,m.role,${eligible} eligible FROM members m JOIN staff_registration r ON r.member_id=m.id WHERE m.id=? AND m.id<>? AND m.home_format='brew' AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)`).bind(id,v.id).first();check(person,'Профиль недоступен.',404);
  const granted={};for(const scope of v.is_owner?scopes:[])granted[scope]=Boolean(await db.prepare('SELECT id FROM settings WHERE id=?').bind(marker(scope,person.role,id)).first());
  if(!v.is_owner)check(await db.prepare(`SELECT ${grantSql('payroll')} ok`).bind(v.id).first('ok'),'Полномочие отозвано.',403);
  const rates=await list(db.prepare("SELECT id,body,created_at FROM board_entries WHERE kind='personal-rate' AND workspace='brew' AND branch=? ORDER BY created_at DESC,id DESC LIMIT 20").bind(id));
  return {person,granted,rates:rates.map(r=>({...r,...JSON.parse(r.body)}))};
}
export async function saveProfileExtras(db,v,b){
  const old=await profileExtras(db,v,str(b.id,200));
  check(b.confirm===true,'Подтвердите отдельное действие для выбранного сотрудника.');
  const actor="EXISTS(SELECT 1 FROM settings s JOIN members a ON s.id='owner/'||a.id JOIN staff_registration ar ON ar.member_id=a.id WHERE a.id=? AND a.active_format='brew' AND ar.approval_status='approved')";
  if(b.action==='grant'||b.action==='revoke'){
    check(v.is_owner,'Полномочия выдаёт только владелец.',403);
    check(scopes.includes(b.scope)&&old.person.eligible&&b.role===old.person.role,'Должность или доступ изменились.',409);
    const guard=`${actor} AND EXISTS(SELECT 1 FROM members m JOIN staff_registration r ON r.member_id=m.id WHERE m.id=? AND m.role=? AND ${eligible})`;
    const key=marker(b.scope,b.role,b.id);
    const sql=b.action==='grant'?`INSERT OR IGNORE INTO settings(id) SELECT ? WHERE ${guard}`:`DELETE FROM settings WHERE id=? AND ${guard}`;
    await db.prepare(sql).bind(key,v.id,b.id,b.role).run();
  }else{
    check(b.action==='rate','Неизвестное действие.');
    const amount=rublesToCents(b.amount);check(amount!==null,'Укажите сумму.');
    const unit=str(b.unit,40);check(['за час','за смену','за месяц'].includes(unit),'Выберите единицу ставки.');
    check(typeof b.token==='string'&&/^[a-f0-9-]{36}$/.test(b.token),'Откройте форму заново.');
    const body=JSON.stringify({amount,unit});
    const writer=v.is_owner?actor:grantSql('payroll');
    await db.prepare(`INSERT OR IGNORE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) SELECT ?,'personal-rate','',?,'','',?,?,?,'ready','','brew' WHERE ${writer} AND EXISTS(SELECT 1 FROM members m WHERE m.id=? AND m.home_format='brew' AND EXISTS(SELECT 1 FROM staff_registration WHERE member_id=m.id AND approval_status='approved') AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id))`).bind('personal-rate:'+b.token,b.id,body,v.id,Date.now(),v.id,b.id).run();
    const saved=await db.prepare("SELECT body FROM board_entries WHERE id=? AND branch=? AND author=?").bind('personal-rate:'+b.token,b.id,v.id).first();check(saved?.body===body,'Запись изменилась. Откройте профиль заново.',409);
  }
  return profileExtras(db,v,b.id);
}
