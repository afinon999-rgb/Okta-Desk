import {leaveMembership} from './group-membership.js';
import {privateGroupKey} from './conversations.js';
import {staffSnapshot} from './owner-profiles.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {activeRoleSql,staffAudit} from './staff-rights.js';
import {revokeGrants} from './staff-delegation.js';
import {profileWorkplaces} from '../internal-workplaces.js';
import {canRemoveMember} from '../account-rights.js';
import {defaultRoles,canManageStaff} from '../roles.js';
import {cafeDay} from '../shared.js';
import {avatarField,check,json,list,sha256,str} from './common.js';
import {readAuthBody} from './local-auth.js';
import {roleCatalog} from './role-profiles.js';
import {requireFormat} from './workspaces.js';

export const removedIdentity=id=>sha256('okta-desk:removed-account:v1:'+id);
const protection='У аккаунта владельца нельзя отозвать доступ. Сначала необходимо передать владение приложением.';
// A deletion is authorized against two member snapshots. Changes to either party's role,
// membership, approval, workspace or role profile invalidate the write in the D1 batch.
const members=`SELECT m.id,m.name,m.role,m.home_format,m.active_format,m.dual_access,${avatarField('m.id')} avatar_version,r.workplace,r.workplace_name,r.extra_workplaces,r.approval_status AS staff_approval,COALESCE(p.version,0) AS policy_version,
  CASE WHEN s.id IS NOT NULL OR lower(r.email)=? THEN 1 ELSE 0 END is_owner,
  ${staffSnapshot} snapshot
  FROM members m LEFT JOIN staff_registration r ON r.member_id=m.id
  LEFT JOIN settings s ON s.id='owner/'||m.id LEFT JOIN role_profiles p ON p.id=m.role`;
const ownerEmail=env=>(env.TEAM_OWNER_EMAIL||'').trim().toLowerCase();
function asMember(record,catalog){
  const profile=catalog[record.role]||defaultRoles.member;
  return {...record,profile,is_owner:Boolean(record.is_owner),role_label:profile.title,role_area:profile.area,
    is_lead:Boolean(record.is_owner||profile.lead),staff_access:record.staff_approval==='approved'&&!!record.home_format};
}
export async function removalDirectory(env,viewer){
  check(canManageStaff(viewer),'Управление аккаунтами недоступно.',403);
  const [rows,catalog]=await Promise.all([list(env.DB.prepare(members+`
    WHERE m.id<>? AND m.home_format IS NOT NULL AND r.approval_status='approved' ORDER BY m.name COLLATE NOCASE`)
    .bind(ownerEmail(env),viewer.id)),roleCatalog(env.DB)]);
  const entries=rows.map(r=>asMember(r,catalog)).filter(p=>canRemoveMember(viewer,p));
  return {members:entries.map(({id,name,role,role_label,role_area,is_lead,is_owner,home_format,dual_access,avatar_version,workplace,workplace_name,extra_workplaces})=>
    ({id,name,role,role_label,role_area,is_lead,is_owner,home_format,dual_access,avatar_version,...(viewer.is_owner?profileWorkplaces({workplace,workplace_name,extra_workplaces}):{})}))};
}

// Preserve the original member ID on all authored records. Revoked sessions,
// scheduled sends and personal delegations cannot come back with a restoration.
export async function removeAccount(req,env,ctx,viewer,restore=false){
  const b=await readAuthBody(req,1024),db=env.DB;
  check(b.confirm===true&&Object.keys(b).every(k=>['id','confirm','revision',...(restore?['role','role_version','dual_access']:[])].includes(k)),'Подтвердите изменение доступа.');
  const id=str(b.id,200),key='staff-archive:'+id;
  check(id!==viewer.id&&canManageStaff(viewer)&&(!restore||viewer.is_owner),'Нет права на изменение аккаунта.',403);
  requireFormat(viewer,req);
  const owner=ownerEmail(env);
  const [record,catalog,archived]=await Promise.all([
    db.prepare(members+' WHERE m.id=?').bind(owner,id).first(),roleCatalog(db),
    db.prepare("SELECT workspace,title,signature FROM board_entries WHERE id=? AND kind='staff-archive' AND branch=?").bind(key,id).first()
  ]);
  check(record,'Аккаунт недоступен.',404);
  const target=asMember(record,catalog);
  check(!target.is_owner,protection,403);
  check(target.home_format===viewer.active_format&&(viewer.is_owner||!target.dual_access),'Вы не можете изменить этот аккаунт.',403);
  const guard=`${formatActor} AND EXISTS(SELECT 1 FROM (${members}) current WHERE current.id=? AND current.snapshot=? AND current.policy_version=? AND current.active_format=?)`;
  const args=[...formatActorArgs(viewer),owner,id,target.snapshot,target.policy_version,target.active_format];
  const conflict='Аккаунт или права изменились. Обновите список.';
  if(restore){
    check(archived&&archived.workspace===viewer.active_format&&archived.signature===b.revision&&target.role==='removed'&&target.staff_approval==='declined',conflict,409);
    check(catalog[archived.title],'Сначала восстановите назначенную роль.',409);
    check(b.role===archived.title&&b.role_version===catalog[archived.title].version&&b.dual_access===Boolean(target.dual_access),'Подтвердите текущую версию роли и доступ к форматам.',409);
    const [changed]=await db.batch([
      db.prepare(`UPDATE members SET role=? WHERE id=? AND ${guard} AND ${activeRoleSql('?')} AND COALESCE((SELECT version FROM role_profiles WHERE id=?),0)=?
        AND EXISTS(SELECT 1 FROM board_entries WHERE id=? AND kind='staff-archive' AND signature=? AND title=?)`)
        .bind(archived.title,id,...args,archived.title,archived.title,b.role_version,key,b.revision,archived.title),
      db.prepare("UPDATE staff_registration SET approval_status='approved' WHERE member_id=? AND changes()=1").bind(id),
      db.prepare("DELETE FROM board_entries WHERE id=? AND changes()=1").bind(key),
      staffAudit(db,viewer,'staff-restore',id,b.revision)
    ]);
    check(changed.meta.changes,conflict,409);
    return json({restored:true});
  }
  if(archived&&target.role==='removed')return json({removed:true,self:false,revision:archived.signature});
  if(b.revision!==undefined)check(b.revision===await sha256(target.snapshot),conflict,409);
  check(canRemoveMember(viewer,target),'Вы не можете удалить этот аккаунт.',403);
  const revision=crypto.randomUUID(),now=Date.now();
  const won="EXISTS(SELECT 1 FROM board_entries WHERE id=? AND kind='staff-archive' AND signature=?)";
  const write=(sql,...values)=>db.prepare(sql+' AND '+won).bind(...values,key,revision);
  const day=cafeDay(now),time=new Date(now+3*3600000).toISOString().slice(11,16);
  const future="(day>? OR (day=? AND ?<CASE shift WHEN 'first' THEN '15:00' WHEN 'second' THEN '23:00' WHEN 'full' THEN '21:00' END))";
  const groups=`FROM topics t WHERE t.kind='private_group'
    AND EXISTS(SELECT 1 FROM settings WHERE id=${privateGroupKey('?','t.id')})`;
  const [changed]=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT ?,'staff-archive','all',?,'',?,'',?,?,'private',?,? WHERE ${guard}`)
      .bind(key,id,target.role,viewer.id,now,revision,viewer.active_format,...args),
    staffAudit(db,viewer,'staff-archive',id,revision),revokeGrants(db,id),
    ...leaveMembership(db,id,{archive:key,revision}),
    write("UPDATE members SET role='removed' WHERE id=?",id),
    write("UPDATE staff_registration SET approval_status='declined' WHERE member_id=?",id),
    write("UPDATE local_accounts SET version=version+1,recovery_code_hash=NULL WHERE member_id=?",id),
    ...['local_sessions','local_auth_tokens','email_access_requests','mention_push_devices'].map(table=>write('DELETE FROM '+table+' WHERE member_id=?',id)),
    write("DELETE FROM settings WHERE id='push-preview/'||hex(?)",id),
    write("UPDATE assistant_grants SET status='revoked',digest=NULL WHERE (requested_by=? OR approved_by=?) AND status IN ('active','approved','pending')",id,id),
    // Rotate each affected roster before removing its membership marker. A
    // missing version is no longer accepted, even after an explicit restoration.
    write(`DELETE FROM settings WHERE id IN (SELECT version.id FROM settings version JOIN topics t
      ON version.id>='private-group-version/'||hex(t.id)||'/' AND version.id<'private-group-version/'||hex(t.id)||'0'
      WHERE t.kind='private_group' AND EXISTS(SELECT 1 FROM settings WHERE id=${privateGroupKey('?','t.id')}))`,id),
    write(`INSERT INTO settings(id) SELECT 'private-group-version/'||hex(t.id)||'/'||? ${groups}`,crypto.randomUUID(),id),
    write(`INSERT OR IGNORE INTO settings(id) SELECT 'private-group-revoked/'||t.id ${groups}`,id),
    write(`INSERT OR IGNORE INTO settings(id) SELECT 'private-group-retired/'||id FROM topics
      WHERE kind IN ('private_group','group_topic') AND author=?`,id),
    write("DELETE FROM board_entries WHERE kind='chat-unread' AND author=?",id),
    ...['private-group','private-group-admin'].map(prefix=>write(`DELETE FROM settings WHERE id>='${prefix}/'||hex(?)||'/' AND id<'${prefix}/'||hex(?)||'0'`,id,id)),
    write("DELETE FROM scheduled_direct_messages WHERE (author=? OR topic_id IN (SELECT id FROM topics WHERE kind='direct' AND (peer_a=? OR peer_b=?)))",id,id,id),
    write(`UPDATE schedule_shifts SET version=version+1,write_id=? WHERE EXISTS(SELECT 1 FROM schedule_assignments a
      WHERE a.branch=schedule_shifts.branch AND a.day=schedule_shifts.day AND a.shift=schedule_shifts.shift AND a.area=schedule_shifts.area AND a.member_id=? AND ${future})`,revision,id,day,day,time),
    write('DELETE FROM schedule_assignments WHERE member_id=? AND '+future,id,day,day,time)
  ]);
  check(changed.meta.changes,conflict,409);
  return json({removed:true,self:false,revision});
}

// The owner explicitly approves the actual current role on restoration. Expose
// neither the contents of the archived profile nor any authentication data.
export async function archivedStaff(db,viewer){
  check(viewer.staff_access&&viewer.is_owner,'Восстановление доступно владельцу.',403);
  const items=await list(db.prepare(`SELECT e.branch id,e.signature revision,e.title role,COALESCE(p.version,0) role_version,m.dual_access,e.created_at
    FROM board_entries e JOIN members m ON m.id=e.branch AND m.role='removed' AND m.home_format=e.workspace
    JOIN staff_registration r ON r.member_id=m.id AND r.approval_status='declined'
    LEFT JOIN role_profiles p ON p.id=e.title
    WHERE e.kind='staff-archive' AND e.workspace=? AND ${formatActor} ORDER BY e.created_at DESC`)
    .bind(viewer.active_format,...formatActorArgs(viewer)));
  return {items:items.map(r=>({...r,dual_access:Boolean(r.dual_access)}))};
}
