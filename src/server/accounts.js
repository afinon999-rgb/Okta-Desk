import {sweepVoiceObjects} from './voice-cleanup.js';
import {profileWorkplaces} from '../internal-workplaces.js';
import {canRemoveMember} from '../account-rights.js';
import {defaultRoles} from '../roles.js';
import {cafeDay} from '../shared.js';
import {pokerRemovalStatements} from '../poker-service.js';
import {ApiError,avatarField,check,json,list,sha256,str} from './common.js';
import {readAuthBody,signedOutCookie} from './local-auth.js';
import {roleCatalog} from './role-profiles.js';
import {requireFormat} from './workspaces.js';

export const removedIdentity=id=>sha256('okta-desk:removed-account:v1:'+id);
const removedLabel='Удалённый сотрудник';
const protection='У аккаунта владельца нельзя отозвать доступ. Сначала необходимо передать владение приложением.';
// A deletion is authorized against two member snapshots. Changes to either party's role,
// membership, approval, workspace or role profile invalidate the write in the D1 batch.
const members=`SELECT m.id,m.name,m.role,m.home_format,m.active_format,m.dual_access,${avatarField('m.id')} avatar_version,r.workplace,r.workplace_name,r.extra_workplaces,r.approval_status AS staff_approval,COALESCE(p.version,0) AS policy_version,
  CASE WHEN s.id IS NOT NULL OR lower(r.email)=? THEN 1 ELSE 0 END is_owner,
  json_array(m.role,m.home_format,m.active_format,m.dual_access,r.approval_status,s.id,r.email,COALESCE(p.version,0)) snapshot
  FROM members m LEFT JOIN staff_registration r ON r.member_id=m.id
  LEFT JOIN settings s ON s.id='owner/'||m.id LEFT JOIN role_profiles p ON p.id=m.role`;
const ownerEmail=env=>(env.TEAM_OWNER_EMAIL||'').trim().toLowerCase();
function asMember(record,catalog){
  const profile=catalog[record.role]||defaultRoles.member;
  return {...record,profile,is_owner:Boolean(record.is_owner),role_label:profile.title,role_area:profile.area,
    is_lead:Boolean(record.is_owner||profile.lead),staff_access:record.staff_approval==='approved'&&!!record.home_format};
}
export async function removalDirectory(env,viewer){
  check(viewer.staff_access&&(viewer.is_owner||['manager','barChef','kitchenChef'].includes(viewer.role)),'Управление аккаунтами недоступно.',403);
  const [rows,catalog]=await Promise.all([list(env.DB.prepare(members+`
    WHERE m.id<>? AND m.home_format IS NOT NULL AND r.approval_status='approved' ORDER BY m.name COLLATE NOCASE`)
    .bind(ownerEmail(env),viewer.id)),roleCatalog(env.DB)]);
  const entries=rows.map(r=>asMember(r,catalog)).filter(p=>canRemoveMember(viewer,p));
  return {members:entries.map(({id,name,role,role_label,role_area,is_lead,is_owner,home_format,dual_access,avatar_version,workplace,workplace_name,extra_workplaces})=>
    ({id,name,role,role_label,role_area,is_lead,is_owner,home_format,dual_access,avatar_version,...(viewer.is_owner?profileWorkplaces({workplace,workplace_name,extra_workplaces}):{})}))};
}

function reassign(db,id,former,now){
  const move=(table,column)=>db.prepare('UPDATE '+table+' SET '+column+'=? WHERE '+column+'=?').bind(former,id);
  const erase=table=>db.prepare('DELETE FROM '+table+' WHERE member_id=?').bind(id);
  const avatarEntry='avatar:profile:'+id;
  const avatarFiles="SELECT u.object_key FROM board_uploads u WHERE u.entry_id=? AND u.object_key IS NOT NULL";
  const day=cafeDay(now),time=new Date(now+3*3600000).toISOString().slice(11,16);
  // A kitchen half shift has no recorded end time. Keep today's undated-in-time
  // assignment under the former employee label; future assignments still clear.
  const upcoming="(day>? OR (day=? AND ?<CASE shift WHEN 'first' THEN '15:00' WHEN 'second' THEN '23:00' WHEN 'full' THEN '21:00' END))";
  return [
    db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES(?,?,'removed',0)").bind(former,removedLabel),
    db.prepare("DELETE FROM scheduled_direct_messages WHERE author=? OR topic_id IN (SELECT id FROM topics WHERE kind='direct' AND (peer_a=? OR peer_b=?))").bind(id,id,id),
    db.prepare("UPDATE messages SET body='Голосовое сообщение удалено' WHERE author=? AND seq IN (SELECT message_seq FROM direct_voice_notes)").bind(id),
    db.prepare('DELETE FROM direct_voice_notes WHERE message_seq IN (SELECT seq FROM messages WHERE author=?)').bind(id),
    db.prepare("DELETE FROM settings WHERE id='push-preview/'||hex(?)").bind(id),
    db.prepare("DELETE FROM settings WHERE id>='chat-hidden/'||hex(?)||'/' AND id<'chat-hidden/'||hex(?)||'0'").bind(id,id),
    db.prepare("DELETE FROM settings WHERE id>='room-excluded/'||hex(?)||'/' AND id<'room-excluded/'||hex(?)||'0'").bind(id,id),
    db.prepare("DELETE FROM settings WHERE id>='private-group/'||hex(?)||'/' AND id<'private-group/'||hex(?)||'0'").bind(id,id),
    db.prepare("DELETE FROM settings WHERE id>='private-group-admin/'||hex(?)||'/' AND id<'private-group-admin/'||hex(?)||'0'").bind(id,id),
    move('topics','author'),move('topics','peer_a'),move('topics','peer_b'),move('messages','author'),move('materials','editor'),move('recipe_edits','editor'),
    // Preserve authored text, even when someone mentioned a former colleague. Remove the
    // structured profile links and notification targets. Other UTF-16 mention offsets stay valid.
    db.prepare(`UPDATE messages SET mentions=(SELECT json_group_array(json(value)) FROM json_each(messages.mentions)
      WHERE json_extract(value,'$.id')<>?) WHERE EXISTS(SELECT 1 FROM json_each(messages.mentions) WHERE json_extract(value,'$.id')=?)`).bind(id,id),
    move('tasks','person_id'),move('completions','member_id'),move('task_comments','author'),
    db.prepare(`UPDATE schedule_shifts SET version=version+1,write_id=? WHERE EXISTS(SELECT 1 FROM schedule_assignments a
      WHERE a.branch=schedule_shifts.branch AND a.day=schedule_shifts.day AND a.shift=schedule_shifts.shift AND a.area=schedule_shifts.area AND a.member_id=?)`)
      .bind(crypto.randomUUID(),id),
    db.prepare('DELETE FROM schedule_assignments WHERE member_id=? AND '+upcoming).bind(id,day,day,time),
    move('schedule_assignments','member_id'),
    db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM ('+avatarFiles+')').bind(avatarEntry),
    db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+avatarFiles+')').bind(avatarEntry),
    db.prepare("DELETE FROM board_entries WHERE id=? AND kind='profile-avatar' AND author=?").bind(avatarEntry,id),
    db.prepare("DELETE FROM board_entries WHERE author=? AND workspace='brew' AND kind='chat-reaction'").bind(id),
    db.prepare("UPDATE board_entries SET status='archived' WHERE author=? AND kind='custom-sticker' AND status='ready'").bind(id),
    db.prepare(`UPDATE board_entries SET status='discarded',title='',body='',signature=''
      WHERE author=? AND kind<>'chat-album' AND NOT(kind='invoices' AND status='invoice-archive') AND status NOT IN ('ready','withdrawn','expired')`).bind(id),
    db.prepare(`UPDATE board_uploads SET name='Файл' WHERE entry_id IN(SELECT id FROM board_entries WHERE author=? AND status='discarded')`).bind(id),
    db.prepare("DELETE FROM board_entries WHERE author=? AND kind='staff-phone'").bind(id),
    db.prepare("DELETE FROM board_entries WHERE kind='chat-unread' AND author=?").bind(id),
    move('board_entries','author'),
    db.prepare('DELETE FROM assistant_grants WHERE requested_by=? OR approved_by=?').bind(id,id),
    move('employment_starts','updated_by'),move('staff_merits','awarded_by'),
    ...['local_auth_tokens','mention_push_devices','message_mentions','regional_reads','reads'].map(erase)
    // Deleting members cascades to the private registration, local credentials and sessions,
    // email access requests, achievements, service dates, personal mutes and poker receipts.
  ];
}

async function discardUploads(env,former){
  // The transaction already hid incomplete uploads and erased their saved forms. Keep
  // discarded rows until R2 confirms erasure so the regular upload garbage collector can retry.
  const db=env.DB;
  const filter="entry_id IN (SELECT id FROM board_entries WHERE author=? AND status='discarded')";
  if(env.BUCKET)for(;;){
    const files=await list(db.prepare('SELECT object_key FROM board_uploads WHERE '+filter+' AND object_key IS NOT NULL LIMIT 64').bind(former));
    if(!files.length)break;
    const keys=files.map(f=>f.object_key),encoded=JSON.stringify(keys);
    await env.BUCKET.delete(keys);
    await db.batch([
      db.prepare('DELETE FROM file_inspections WHERE object_key IN (SELECT value FROM json_each(?))').bind(encoded),
      db.prepare('UPDATE board_uploads SET object_key=NULL WHERE '+filter+' AND object_key IN (SELECT value FROM json_each(?))').bind(former,encoded)
    ]);
  }
  await db.prepare(`DELETE FROM board_entries WHERE author=? AND status='discarded' AND NOT EXISTS
    (SELECT 1 FROM board_uploads WHERE entry_id=board_entries.id AND object_key IS NOT NULL)`).bind(former).run();
}

export async function removeAccount(req,env,ctx,viewer){
  const b=await readAuthBody(req,1024);
  check(b.confirm===true&&Object.keys(b).every(k=>k==='id'||k==='confirm'),'Подтвердите удаление аккаунта.');
  const id=str(b.id,200),self=id===viewer.id,db=env.DB;
  check(!self,'Удаление собственного аккаунта недоступно.',403);
  {
    check(viewer.staff_access&&(viewer.is_owner||['manager','barChef','kitchenChef'].includes(viewer.role)),'Нет права на удаление аккаунтов.',403);
    requireFormat(viewer,req);
  }
  const owner=ownerEmail(env);
  const [[people],catalog,digest]=await Promise.all([db.batch([
    db.prepare(members+' WHERE m.id IN (?,?)').bind(owner,viewer.id,id)
  ]),roleCatalog(db),removedIdentity(id)]);
  const team=people.results.map(r=>asMember(r,catalog)),person=team.find(p=>p.id===viewer.id),target=team.find(p=>p.id===id);
  check(person&&target,'Аккаунт недоступен.',404);
  check(team.every(p=>p.policy_version===p.profile.version),'Роли изменились. Обновите экран.',409);
  // A marker can protect a former owner; it must never confer rights to the caller.
  const actor={...person,is_owner:viewer.is_owner};
  check(!target.is_owner,protection,403);
  check(canRemoveMember(actor,target),'Вы не можете удалить этот аккаунт.',403);
  const former='removed:'+crypto.randomUUID(),now=Date.now();
  const guard='EXISTS(SELECT 1 FROM ('+members+') current WHERE current.id=? AND current.snapshot=?)';
  const guardArgs=[owner,viewer.id,actor.snapshot,owner,id,target.snapshot];
  for(let attempt=0;;attempt++){
    const poker=await pokerRemovalStatements(db,id,former);
    try{
      await db.batch([
        db.prepare('INSERT INTO account_removals(identity_digest) VALUES(CASE WHEN '+guard+' AND '+guard+' THEN ? ELSE NULL END)')
          .bind(...guardArgs,digest),
        ...reassign(db,id,former,now),...poker,
        db.prepare('DELETE FROM members WHERE id=?').bind(id)
      ]);
      break;
    }catch(error){
      const msg=String(error?.message)+' '+String(error?.cause?.message??'');
      if(/poker_table_version/.test(msg)&&attempt<5)continue;
      if(/poker_table_version|account_removals.identity_digest/.test(msg))throw new ApiError(409,'Аккаунт или права изменились. Обновите экран.');
      throw error;
    }
  }
  const cleanup=Promise.all([discardUploads(env,former),sweepVoiceObjects(env,{drain:true})]).catch(()=>{});
  if(ctx?.waitUntil)ctx.waitUntil(cleanup);else await cleanup;
  const result=json({removed:true,self});
  return result;
}
