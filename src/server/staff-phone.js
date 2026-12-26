import {canManageStaff} from '../roles.js';
import {profileWorkplaces} from '../internal-workplaces.js';
import {avatarField,check,str,list} from './common.js';
import {accessibleTopic} from './conversations.js';
export function normalizeStaffPhone(value,required=false){
  const raw=str(value??'',40,false);
  check(!raw||/^\+?[\d\s()-]+$/.test(raw),'Проверьте номер телефона.');
  const inputDigits=raw.replace(/\D/g,'');
  const digits=raw.startsWith('+')?inputDigits:inputDigits.replace(/^8(?=\d{10}$)/,'7');
  check((!required&&!raw)||(/^[1-9]\d{10,14}$/.test(digits)&&(raw.startsWith('+')||/^[78]\d{10}$/.test(raw.replace(/\D/g,'')))),'Введите номер с кодом страны.');
  return digits?'+'+digits:'';
}
export function phoneWrite(db,id,phone,{conditional=false}={}){
  return db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature)
    SELECT ?,'staff-phone','all','','','',?,id,?,'private','' FROM members WHERE id=?${conditional?' AND changes()=1':''}
    ON CONFLICT(id) DO UPDATE SET body=excluded.body,status='private'`)
    .bind('staff-phone:'+id,phone,Date.now(),id);
}
export async function staffContact(db,viewer,id,topicId){
  check(viewer.staff_access,'Контакты доступны сотрудникам.',403);
  if(topicId){await accessibleTopic(db,topicId,viewer);
    // Reuse the authorized room roster, including its exclusions and workspace scope.
    const {roomContactMember}=await import('./staff-phone-room.js');
    check(await roomContactMember(db,viewer,topicId,id),'Участник недоступен.',404);
  }
  const person=await db.prepare(`SELECT m.id,m.name,m.home_format,m.dual_access,EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id) is_owner,r.workplace,r.workplace_name,r.extra_workplaces,${avatarField('m.id')} avatar_version FROM members m JOIN staff_registration r ON r.member_id=m.id
    WHERE m.id=? AND m.role NOT IN ('assistant','removed') AND r.approval_status='approved'
    AND (?=1 OR m.id=? OR m.home_format=? OR m.dual_access=1)`).bind(id,Number(Boolean(topicId)),viewer.id,viewer.active_format).first();
  check(person,'Контакт недоступен.',404);
  const phone=await db.prepare("SELECT body FROM board_entries WHERE id=? AND author=? AND kind='staff-phone' AND status='private'").bind('staff-phone:'+id,id).first('body');
  const {home_format,dual_access,is_owner,...contact}=person;
  return {person:{...profileWorkplaces(contact),phone:phone||'',can_edit_profile:Boolean(canManageStaff(viewer)&&(viewer.is_owner||id!==viewer.id&&!is_owner&&!dual_access&&home_format===viewer.active_format))}};
}


export async function staffContactDirectory(db,viewer){
  check(viewer.staff_access,'Контакты доступны сотрудникам.',403);
  const rows=await list(db.prepare(`SELECT m.id,m.name,r.workplace,r.workplace_name,r.extra_workplaces,${avatarField('m.id')} avatar_version
    FROM members m JOIN staff_registration r ON r.member_id=m.id WHERE r.approval_status='approved'
    AND m.role NOT IN ('assistant','removed') AND m.home_format IN ('brew','fest')
    AND (m.id=? OR m.home_format=? OR m.dual_access=1) ORDER BY m.name COLLATE NOCASE,m.id`).bind(viewer.id,viewer.active_format));
  return {members:rows.map(profileWorkplaces)};
}
