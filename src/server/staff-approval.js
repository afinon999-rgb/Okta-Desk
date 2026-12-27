import {roleOptionLabel} from '../roles.js';
import {activeRoleSql} from './role-lifecycle.js';
import {revokeGrants} from './staff-delegation.js';
import {check,list,str,sha256} from './common.js';
import {assignable} from './staff-rights.js';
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
const reviewable=`NOT EXISTS(SELECT 1 FROM board_entries WHERE id='staff-archive:'||m.id AND kind='staff-archive') AND m.home_format IS NOT NULL AND m.role<>'assistant' AND m.id<>?
  AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)`;
const applicationSnapshot="json_array(r.approval_status,m.home_format,m.role,m.dual_access,COALESCE(r.approved_format,''),COALESCE(r.approved_role,''))";
const applicationRecord=`SELECT r.approval_status,r.contacted_at,r.approved_format,r.approved_role,r.mailbox_code,
  m.home_format,m.role,m.dual_access,r.workplace,r.workplace_name,r.extra_workplaces,${applicationSnapshot} snapshot
  ${queueFrom}`;
async function applicationRevision(row){return row?sha256(row.snapshot):null;}
export function pendingApplicationsSummary(db,ownerId){return applicationSummaryStatement(db,ownerId).first();}
export function applicationSummaryStatement(db,ownerId){
  return db.prepare(`SELECT count(*)+(SELECT COUNT(*) FROM email_access_requests WHERE status='pending') pending_applications,
    MAX(COALESCE(MAX(r.contacted_at),0),COALESCE((SELECT MAX(requested_at) FROM email_access_requests WHERE status='pending'),0)) application_contact_at
    ${queueFrom} WHERE ${reviewable} AND r.approval_status='pending'`).bind(ownerId);
}

export async function staffApplications(db,viewer){
  check(viewer.is_owner,'Заявки доступны только владельцу.',403);
  const [rows,catalog,email_requests]=await Promise.all([list(db.prepare(`SELECT m.id,r.full_name,r.email,r.workplace,r.workplace_name,r.extra_workplaces,m.home_format,m.role,m.dual_access,r.approval_status AS status,
    r.contact_note,r.contacted_at,r.mailbox_code,r.mailbox_verified_at,r.approved_format,r.approved_role,${applicationSnapshot} snapshot,
    CASE WHEN r.mailbox_code IS NULL THEN 'sites' ELSE 'email' END source ${queueFrom} WHERE ${reviewable} AND r.approval_status IN ('pending','declined')
    ORDER BY r.contacted_at DESC,r.rowid DESC`).bind(viewer.id)),roleCatalog(db),list(db.prepare(`SELECT q.member_id AS id,r.full_name,
    q.email,q.purpose,q.status,q.expires_at FROM email_access_requests q JOIN staff_registration r ON r.member_id=q.member_id
    ORDER BY q.requested_at DESC`))]);
  const roles=Object.fromEntries(Object.values(catalog).map(r=>[r.id,roleOptionLabel(r)]));
  const applications=await Promise.all(rows.map(async entry=>{
    const revision=await applicationRevision(entry),{snapshot,approved_format,approved_role,...fields}=entry;
    return {...profileWorkplaces(fields),role_label:catalog[entry.role]?.title||'Сотрудник',revision};
  }));
  const role_formats=Object.fromEntries(Object.values(catalog).filter(r=>r.workspace).map(r=>[r.id,r.workspace]));
  return {applications,roles,email_requests,...(Object.keys(role_formats).length&&{role_formats})};
}

export async function editApplication(db,viewer,b){
  check(viewer.is_owner,'Заявки исправляет только владелец.',403);
  check(Object.keys(b).every(key=>['id','revision','format','role'].includes(key)),'Передайте только исправление доступа.');
  const id=str(b.id,120),format=b.format,role=b.role;
  check(id!==viewer.id,'Аккаунт владельца защищён.',403);
  check(['brew','fest','both'].includes(format),'Выберите формат доступа сотрудника.');
  check(typeof role==='string'&&role.length<=90&&assignable(await findRole(db,role),format,false),'Выберите существующую должность.');
  check(typeof b.revision==='string'&&/^[a-f0-9]{64}$/.test(b.revision),'Откройте актуальную заявку.',409);
  const record=db.prepare(`${applicationRecord} WHERE ${reviewable} AND m.id=?`).bind(viewer.id,id);
  const row=await record.first(),stale='Заявка уже изменилась. Откройте актуальную версию.';
  check(row,'Заявка недоступна.',404);
  check(['pending','declined'].includes(row.approval_status),'Решение уже принято. Изменяйте доступ в анкете сотрудника.',409);
  const home=format==='both'?row.home_format:format,dual=Number(format==='both');
  const matches=current=>current&&['pending','declined'].includes(current.approval_status)&&current.home_format===home&&current.role===role&&
    Number(current.dual_access)===dual&&current.approved_format===format&&current.approved_role===role;
  if(matches(row))return {id,status:row.approval_status,revision:await applicationRevision(row)};
  check(await applicationRevision(row)===b.revision,stale,409);
  const switchFormat=format!=='both'&&format!==row.home_format;
  const shared=switchFormat?profileWorkplaces(row).workplaces.filter(place=>internalWorkplaces.some(internal=>internal.id===place.id)):[];
  const resetWorkplace=switchFormat?'workplace=?,workplace_name=?,extra_workplaces=?,':'';
  const workplaceParams=switchFormat?[shared[0]?.id??null,shared[0]?.name??null,JSON.stringify(shared.slice(1))]:[];
  const workplaceGuard=switchFormat?' AND workplace IS ? AND extra_workplaces=?':'';
  const save=db.prepare(`UPDATE staff_registration SET approved_format=?,approved_role=?,${resetWorkplace} reclaim_at=NULL
    WHERE member_id=? AND approval_status=? AND approved_format IS ? AND approved_role IS ? AND ${activeRoleSql('?')}`+workplaceGuard)
    .bind(format,role,...workplaceParams,id,row.approval_status,row.approved_format,row.approved_role,role,...(switchFormat?[row.workplace,row.extra_workplaces]:[]));
  await db.batch([save,db.prepare(`UPDATE members SET home_format=?,active_format=?,dual_access=?,role=?
    WHERE id=? AND changes()=1 AND home_format=? AND role=? AND dual_access=?`)
    .bind(home,home,dual,role,id,row.home_format,row.role,row.dual_access),revokeGrants(db,id)]);
  const saved=await record.first();
  check(matches(saved),stale,409);
  return {id,status:saved.approval_status,revision:await applicationRevision(saved)};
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
    check(typeof b.role==='string'&&b.role.length<=90&&assignable(await findRole(db,b.role),b.format,false),'Выберите существующую должность.');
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
      ${resetWorkplace} mailbox_verified_at=COALESCE(mailbox_verified_at,?),reclaim_at=NULL WHERE member_id=? AND approval_status=? AND ${activeRoleSql('?')}`+guard).bind(status,format,role,Date.now(),...workplaceParams,approve&&b.mailbox_confirmed===true?Date.now():null,id,previous,role||'',...(switchFormat?[row.workplace,row.extra_workplaces]:[]));
    if(approve){
      // The status transition and role grant share one transaction. A lost race cannot change a later role assignment.
      await db.batch([saveDecision,db.prepare(`UPDATE members SET role=?,role_confirmed=1,
        home_format=CASE WHEN ?='both' THEN home_format ELSE ? END,
        active_format=CASE WHEN ?='both' THEN home_format ELSE ? END,dual_access=?
        WHERE id=? AND changes()=1`).bind(role,format,format,format,format,Number(format==='both'),id),revokeGrants(db,id)]);
    }else await db.batch([saveDecision,db.prepare("DELETE FROM board_entries WHERE author=? AND kind='staff-phone' AND changes()=1").bind(id)]);
  }
  const saved=await record.first();
  check(saved?.approval_status===status&&(!approve||(saved.approved_format===format&&saved.approved_role===role)),stale,409);
  return {id,status};
}
