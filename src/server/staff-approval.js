import {check,list,str} from './common.js';
import {roleCatalog,findRole} from './role-profiles.js';
import {internalWorkplaces,profileWorkplaces} from '../internal-workplaces.js';

export function requireStaff(viewer){
  check(!viewer.needs_registration,'Сначала завершите регистрацию.',409);
  check(viewer.staff_access,viewer.staff_approval==='declined'?'Заявка на доступ отклонена.':'Заявка ожидает решения владельца.',403);
}

export async function contactOwner(db,viewer,b){
  check(!viewer.needs_registration,'Сначала завершите регистрацию.',409);
  check(!viewer.is_owner,'Анкету владельца подтверждать не требуется.',403);
  check(Object.keys(b).every(k=>k==='note'),'Передайте только текст обращения.');
  const note=str(b.note,600,false);
  await db.prepare(`UPDATE staff_registration SET contact_note=?,contacted_at=?,approval_status='pending'
    WHERE member_id=? AND (approval_status='pending' AND (contacted_at IS NULL OR COALESCE(contact_note,'')='' AND ?<>'')
      OR approval_status='declined' AND contacted_at IS NULL)`).bind(note,Date.now(),viewer.id,note).run();
  const stored=await db.prepare('SELECT contact_note FROM staff_registration WHERE member_id=?').bind(viewer.id).first('contact_note');
  check(stored===note,'Обращение уже рассмотрено или отправлено. Обновите статус заявки.',409);
  return {sent:true};
}

const queueFrom=`FROM staff_registration r JOIN members m ON m.id=r.member_id`;
const reviewable=`m.home_format IS NOT NULL AND m.role<>'assistant' AND m.id<>?
  AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)`;
export function pendingApplicationsSummary(db,ownerId){return applicationSummaryStatement(db,ownerId).first();}
export function applicationSummaryStatement(db,ownerId){
  return db.prepare(`SELECT count(*)+(SELECT COUNT(*) FROM email_access_requests WHERE status='pending') pending_applications,
    MAX(COALESCE(MAX(r.contacted_at),0),COALESCE((SELECT MAX(requested_at) FROM email_access_requests WHERE status='pending'),0)) application_contact_at
    ${queueFrom} WHERE ${reviewable} AND r.approval_status='pending'`).bind(ownerId);
}

export async function staffApplications(db,viewer){
  check(viewer.is_owner,'Заявки доступны только владельцу.',403);
  const [rows,catalog,email_requests]=await Promise.all([list(db.prepare(`SELECT m.id,r.full_name,r.email,r.workplace,r.workplace_name,r.extra_workplaces,m.home_format,m.role,r.approval_status AS status,
    r.contact_note,r.contacted_at,r.mailbox_code,r.mailbox_verified_at,CASE WHEN r.mailbox_code IS NULL THEN 'sites' ELSE 'email' END source ${queueFrom} WHERE ${reviewable} AND r.approval_status IN ('pending','declined')
    ORDER BY r.contacted_at DESC,r.rowid DESC`).bind(viewer.id)),roleCatalog(db),list(db.prepare(`SELECT q.member_id AS id,r.full_name,
    q.email,q.purpose,q.status,q.expires_at FROM email_access_requests q JOIN staff_registration r ON r.member_id=q.member_id
    ORDER BY q.requested_at DESC`))]);
  const roles=Object.fromEntries(Object.values(catalog).map(r=>[r.id,r.title]));
  return {applications:rows.map(entry=>({...profileWorkplaces(entry),role_label:roles[entry.role]||'Сотрудник'})),roles,email_requests};
}

export async function decideApplication(db,viewer,b,emailDecision=false){
  check(viewer.is_owner,'Заявки рассматривает только владелец.',403);
  const id=str(b.id,120),status=b.status,previous=b.previous??'pending';
  check(['approved','declined'].includes(status)&&['pending','declined'].includes(previous),'Неизвестное решение.');
  check(id!==viewer.id,'Аккаунт владельца защищён.',403);
  const approve=status==='approved';
  let format=null,role=null;
  if(approve){
    check(['brew','fest','both'].includes(b.format),'Выберите формат доступа сотрудника.');
    check(typeof b.role==='string'&&b.role.length<=90&&await findRole(db,b.role),'Выберите существующую должность.');
    format=b.format;role=b.role;
  }else check(b.format===undefined&&b.role===undefined,'Для отклонения заявки передайте только решение.');

  const record=db.prepare(`SELECT r.approval_status,r.contacted_at,r.approved_format,r.approved_role,r.mailbox_code,m.home_format,r.workplace,r.workplace_name,r.extra_workplaces
    ${queueFrom} WHERE ${reviewable} AND m.id=?`).bind(viewer.id,id);
  const row=await record.first();
  check(row&&(!emailDecision||row.mailbox_code),'Заявка недоступна.',404);
  check(b.mailbox_confirmed===undefined||typeof b.mailbox_confirmed==='boolean'&&approve&&row.mailbox_code,'Неприменимая отметка проверки почты.');
  const stale='Решение уже изменилось. Обновите список заявок.';
  if(row.approval_status!==status){
    check(row.approval_status===previous,stale,409);
    // Retail workplaces belong to the requested format. Internal departments serve both.
    const switchFormat=approve&&format!=='both'&&format!==row.home_format;
    const shared=switchFormat?profileWorkplaces(row).workplaces.filter(place=>internalWorkplaces.some(internal=>internal.id===place.id)):[];
    const resetWorkplace=switchFormat?'workplace=?,workplace_name=?,extra_workplaces=?,':'';
    const workplaceParams=switchFormat?[shared[0]?.id??null,shared[0]?.name??null,JSON.stringify(shared.slice(1))]:[];
    const guard=switchFormat?' AND workplace IS ? AND extra_workplaces=?':'';
    const saveDecision=db.prepare(`UPDATE staff_registration SET approval_status=?,approved_format=?,approved_role=?,contacted_at=COALESCE(contacted_at,?),
      ${resetWorkplace} mailbox_verified_at=COALESCE(mailbox_verified_at,?),reclaim_at=NULL WHERE member_id=? AND approval_status=?`+guard).bind(status,format,role,Date.now(),...workplaceParams,approve&&b.mailbox_confirmed===true?Date.now():null,id,previous,...(switchFormat?[row.workplace,row.extra_workplaces]:[]));
    if(approve){
      // The status transition and role grant share one transaction. A lost race cannot change a later role assignment.
      await db.batch([saveDecision,db.prepare(`UPDATE members SET role=?,role_confirmed=1,
        home_format=CASE WHEN ?='both' THEN home_format ELSE ? END,
        active_format=CASE WHEN ?='both' THEN home_format ELSE ? END,dual_access=?
        WHERE id=? AND changes()=1`).bind(role,format,format,format,format,Number(format==='both'),id)]);
    }else await saveDecision.run();
  }
  const saved=await record.first();
  check(saved?.approval_status===status&&(!approve||(saved.approved_format===format&&saved.approved_role===role)),stale,409);
  return {id,status};
}
