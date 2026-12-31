import {setRoleArchived,activeRoleSql} from './role-lifecycle.js';
import {checkedUploadSet} from './material-upload-guard.js';
import {personalOwner} from './owner-ai.js';
import {savePrivateGroup,changeGroupMember} from './private-groups.js';
import {groupTopicOrdersStatement,saveGroupTopic,saveGroupTopicOrder,setGroupTopicPin} from './group-topics.js';
import {applyPreferences,topicPreferencesStatement} from './chat-preferences.js';
import {homeNotes,homeTasks} from './overview-personal.js';
import {canUseExpenses} from './expenses.js';
import {profileWorkplaces} from '../internal-workplaces.js';
import {orderedTopics,saveTopicOrder,topicOrdersStatement} from './topic-order.js';
import {googleSheetUrl,locationRows,saveWorkplace} from './workspaces.js';
import {applicationSummaryStatement} from './staff-approval.js';
import {removedIdentity} from './accounts.js';
import {currentSession,hasLocalSessionCookie,localSessionDigest,normalizeEmail,sessionJoins} from './local-auth.js';
import {checkedMaterial} from './inspected-files.js';
import { areas,kinds,repeats,inScope,validDay,onDay,cafeDay,dayDelta } from '../shared.js';
import {visibleRoles} from './staff-rights.js';
import {canAssignTaskTo,canDo,canManageTeam,canRemoveMaterial,defaultRoles,isLeader,ownerTitle,roleFunctions,roleProfile,scheduleRecipeArea} from '../roles.js';
import {archivedRolesFromRows,findRole,roleCatalog,saveRoleProfile,assignRole,unpackRole,catalogFromRows,roleRows} from './role-profiles.js';
import {newsStatement,newsResult,pinnedTopicsStatement,setChatMark,updateTopicPlacement} from './bulletin.js';
import { chatRegions } from '../collections.js';
import {commonChatId,topicEmoji,validTopicEmoji} from '../topics.js';

import {ApiError,avatarField,check,list,changes,str,pick,token} from './common.js';
import {announcementRoom,newsDesk,isNewsDesk} from '../broadcast.js';
import {cityMessage,roomMessageView,checkNewsWriter} from './news-access.js';
import {blockedBulletinWrite} from './security-alerts.js';
import {documentRemoverWhereFor,documentWriterWhereFor,documentWriterWhere,documentRemoverWhere,documentWriterArgs,materialBody,materialRemoverArgs,materialRemoverWhere,materialWriterArgs,materialWriterWhere,recheckMaterialRemover,recheckMaterialWriter,requireMaterialWriter} from './material-access.js';
import {saveChatMessage,editChatMessage} from './mentions.js';
import {requireCustomSticker} from './sticker-access.js';
import {unreadMention,unreadJoin,unreadKey,openDirect,accessibleTopic,privateRoomsStatement,lastBodySql,chatMember,chatRoomAccess,chatWorkspace,roomExclusionKey} from './conversations.js';
function canEdit(viewer,key,area){check(canDo(viewer,key,area),'Для вашей роли редактирование этого раздела закрыто.',403);}
async function memberFor(req,env,withSeedStatus=false,{verifiedOwnerOnly=false}={}){
  // A selected local session never falls back to an ambient Sites login, even after revocation.
  const local=hasLocalSessionCookie(req),expected=req.headers.get('X-Okta-Account');
  const nativeId=req.headers.get('oai-authenticated-user-id'),nativeEmail=req.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  const digest=local?await localSessionDigest(req):null;
  const signIn='Войдите в аккаунт, которому открыт доступ к Okta-Desk.';
  const changed='Аккаунт изменился. Обновите приложение.';
  check(local?digest:nativeId&&nativeEmail&&!nativeId.startsWith('removed:'),signIn,401);
  if(!local)check(!expected||expected===nativeId,changed,409);
  const source=local?sessionJoins:'FROM members LEFT JOIN local_accounts a ON a.member_id=members.id';
  const member=env.DB.prepare(`SELECT members.id,members.name,members.role,members.joined_at,members.home_format,members.active_format,
    members.dual_access,members.role_confirmed,${avatarField('members.id')} avatar_version,${avatarField('members.id','profile',true)} avatar_revision,
    reg.workplace,reg.workplace_name,reg.extra_workplaces,reg.mailbox_code,reg.reclaim_at,a.email login_email,
    a.member_id IS NOT NULL email_login_enabled,reg.approval_status AS staff_approval,reg.contacted_at IS NOT NULL AS staff_contacted,
    EXISTS(SELECT 1 FROM settings WHERE settings.id='owner/'||members.id) AS owner_marker,
    CASE WHEN rp.id IS NOT NULL THEN json_object('id',rp.id,'title',rp.title,'area',rp.area,'lead',rp.lead,
      'permissions',rp.permissions,'version',rp.version) END role_record
    ${withSeedStatus?`,(SELECT COUNT(*)=2 FROM settings WHERE id IN ('workspaces-v1','brew-news-v1')) AND (SELECT COUNT(*)=2 FROM topics WHERE id IN ('okta-cooks','${commonChatId}')) AS workspace_seeded`:''}
    ${source} LEFT JOIN staff_registration reg ON reg.member_id=members.id LEFT JOIN role_profiles rp ON rp.id=members.role
    WHERE ${local?currentSession:'members.id=?'}`).bind(...(local?[digest,Date.now()]:[nativeId]));
  let person=await member.first();
  if(local)check(person&&!person.id.startsWith('removed:'),signIn,401);
  const id=local?person.id:nativeId,email=local?person.login_email?.trim().toLowerCase():nativeEmail;
  check(email,signIn,401);
  check(!expected||expected===id,changed,409);
  const ownerEmail=!!env.TEAM_OWNER_EMAIL&&email===env.TEAM_OWNER_EMAIL.trim().toLowerCase();
  // The archival review and its confirmation must never bootstrap or repair a login.
  if(verifiedOwnerOnly)check(local&&person?.owner_marker&&ownerEmail&&person.role==='manager'&&person.staff_approval==='approved','Доступно только владельцу.',403);
  const owner=Boolean(person?.owner_marker)||ownerEmail&&!local;
  if(!person){
    let name=req.headers.get('oai-authenticated-user-full-name')??'';
    if(req.headers.get('oai-authenticated-user-full-name-encoding')==='percent-encoded-utf-8'){try{name=decodeURIComponent(name);}catch{name='';}}
    name=(name.trim()||email.split('@')[0]).slice(0,80);
    await env.DB.prepare(`INSERT OR IGNORE INTO members(id,name,role,joined_at)
      SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM account_removals WHERE identity_digest=?)`)
      .bind(id,name,owner?'manager':'member',Date.now(),await removedIdentity(id)).run();
    person=await member.first();
    check(person,'Аккаунт удалён.',401);
  }
  check(person.role!=='removed','Аккаунт в архиве.',401);
  const restoreManager=owner&&person.role!=='manager';
  if(restoreManager){await env.DB.prepare("UPDATE members SET role='manager' WHERE id=?").bind(id).run();person.role='manager';}
  if(owner&&!person.owner_marker)await env.DB.prepare("INSERT OR IGNORE INTO settings(id) VALUES(?)").bind('owner/'+id).run();
  const needsRole=!owner&&person.role==='member'&&!person.role_confirmed;
  const needsRegistration=!person.staff_approval||!person.home_format||needsRole;
  if(owner&&!needsRegistration&&person.staff_approval!=='approved'){
    await env.DB.prepare("UPDATE staff_registration SET approval_status='approved' WHERE member_id=?").bind(id).run();
    person.staff_approval='approved';
  }
  const {mailbox_code:mailboxCode,reclaim_at:reclaimAt,owner_marker,login_email,role_record,...memberFields}=person;
  const access=!needsRegistration&&person.staff_approval==='approved';
  const defaultProfile=Object.hasOwn(defaultRoles,person.role)?defaultRoles[person.role]:null;
  const assigned=(!access&&defaultProfile)||(restoreManager?await findRole(env.DB,'manager'):
    role_record?unpackRole(JSON.parse(role_record)):defaultProfile)||defaultRoles.member;
  // The authoritative owner keeps the stored role's revision for guarded writes.
  const profile=owner?{...assigned,title:ownerTitle,lead:true,area:'all',participates:true,permissions:Object.keys(roleFunctions)}:assigned;
  const inbox=normalizeEmail(env.TEAM_VERIFICATION_INBOX);
  const pendingLocal=local&&!access&&Boolean(mailboxCode);
  const pendingInfo=pendingLocal?{mailbox_code:mailboxCode,can_reapply:Boolean(reclaimAt)}:{};
  if(pendingLocal&&inbox&&inbox!==normalizeEmail(env.TEAM_OWNER_EMAIL))pendingInfo.mailbox_contact=inbox;
  return {...profileWorkplaces(memberFields),...(owner?{dual_access:1}:{}),...pendingInfo,auth_method:local?'email':'sites',email_login_enabled:Boolean(person.email_login_enabled),
    staff_contacted:Boolean(person.staff_contacted),is_owner:owner,...(access?{profile}:{role_label:profile.title}),needs_role:needsRole,needs_registration:needsRegistration,staff_access:access,
    ...((needsRegistration||pendingLocal||owner)?{account_email:email}:{})};
}
const memberInWorkspace="(home_format=? OR dual_access=1 OR EXISTS(SELECT 1 FROM settings s WHERE s.id='owner/'||members.id))";
function chatStatements(db,viewer,region,short,roster){
  // A personal marker in the publishing room may point at an already read
  // broadcast (or the viewer's own). Count it only if the mirror doesn't.
  const unread=`(m.seq IS CAST(marker.branch AS INTEGER) OR m.author<>p.id
    AND (m.lead_broadcast=0 OR m.seq>COALESCE(broadcast_read.through_seq,0))
    AND m.seq>COALESCE(regional_read.through_seq,legacy_read.through_seq,0))`;
  return {
    topics:db.prepare(`SELECT t.*,${lastBodySql(short)} last_body,last.created_at last_at,last.seq last_seq,marker.signature unread_signature,
      (t.region='both' AND t.id<>'${announcementRoom}' AND EXISTS(SELECT 1 FROM messages historic WHERE historic.topic_id=t.id AND historic.region='both')) has_region_archive,
      ${unreadMention('m.topic_id=t.id AND '+cityMessage('t.region'))} unread_mention,
      (SELECT COUNT(*) FROM messages m WHERE m.topic_id=t.id AND ${cityMessage('t.region')} AND ${unread}) unread,
      CASE WHEN t.id='${announcementRoom}' THEN EXISTS(
        SELECT 1 FROM board_entries desk JOIN messages m ON m.seq=CAST(desk.branch AS INTEGER)
        WHERE desk.id=${unreadKey('p.id',"'"+newsDesk+"'","'global'")} AND desk.kind='chat-unread' AND desk.author=p.id
        AND m.topic_id=t.id AND m.lead_broadcast=1 AND NOT ${unread}) END desk_only
      FROM topics t JOIN members p ON p.id=? AND p.active_format=?
      LEFT JOIN regional_reads broadcast_read ON broadcast_read.topic_id=t.id AND broadcast_read.member_id=? AND broadcast_read.region='global'
      LEFT JOIN regional_reads regional_read ON regional_read.topic_id=t.id AND regional_read.member_id=? AND regional_read.region=?
      ${unreadJoin('?')}
      LEFT JOIN reads legacy_read ON legacy_read.topic_id=t.id AND legacy_read.member_id=?
      LEFT JOIN messages last ON last.seq=(
        SELECT m.seq FROM messages m WHERE m.topic_id=t.id AND ${cityMessage('t.region')} ORDER BY m.seq DESC LIMIT 1)
      LEFT JOIN chat_files f ON f.message_seq=last.seq WHERE t.kind IN ('topic','department') AND t.region IN ('both',?) AND ${chatRoomAccess}
      ORDER BY t.rowid`)
      .bind(region,region,viewer.id,viewer.active_format,viewer.id,viewer.id,region,region,viewer.id,region,region),
    rooms:privateRoomsStatement(db,viewer,short),
    personalTopicPrefs:topicPreferencesStatement(db,viewer.id),
    orders:topicOrdersStatement(db,chatWorkspace,region,isLeader(viewer)),
    groupOrders:groupTopicOrdersStatement(db,viewer),
    ...(roster&&{chatDirectory:db.prepare(`SELECT p.id,p.name,p.role,
      EXISTS(SELECT 1 FROM settings WHERE settings.id='owner/'||p.id) is_owner,
      ${avatarField('p.id')} avatar_version,${avatarField('p.id','profile',true)} avatar_revision
      FROM members p WHERE ${chatMember} ORDER BY p.name COLLATE NOCASE`)})
  };
}
function chatSnapshot(rows,viewer,catalog){
  const orders=Object.fromEntries(rows.orders.map(order=>[order.kind,order]));
  const groupOrders=Object.fromEntries(rows.groupOrders.map(order=>[order.kind,order]));
  const desk=rows.rooms.find(isNewsDesk);
  if(desk&&rows.topics.some(t=>t.desk_only))desk.unread_outside_announcements=1;
  for(const topic of rows.topics)delete topic.desk_only;
  const archive=rows.topics.find(t=>t.id===commonChatId&&(viewer.can_remove_common_archive||t.last_at!=null||t.has_region_archive));
  const topics=applyPreferences(orderedTopics(rows.topics.filter(t=>t.id!==commonChatId),orders.topic),rows.personalTopicPrefs);
  const leadership=orderedTopics(rows.rooms.filter(room=>room.kind==='lead'),orders.lead);
  const parseGroup=room=>({...room,group_members:JSON.parse(room.group_members),group_admins:JSON.parse(room.group_admins||'[]')});
  const parents=rows.rooms.filter(room=>room.kind==='direct'||room.kind==='private_group').map(room=>room.kind==='private_group'?{...parseGroup(room),group_order_version:groupOrders['group:'+room.id]?.version||0}:room);
  const children=rows.rooms.filter(room=>room.kind==='group_topic').map(parseGroup);
  const nested=parents.filter(room=>room.kind==='private_group').flatMap(parent=>{
    const arranged=applyPreferences(orderedTopics(children.filter(room=>room.parent_id===parent.id),groupOrders['group:'+parent.id]),rows.personalTopicPrefs);
    return arranged.sort((a,b)=>Number(b.personal_pinned)-Number(a.personal_pinned)||Number(b.pinned)-Number(a.pinned));
  });
  const rooms=applyPreferences(leadership,rows.personalTopicPrefs).concat(applyPreferences(parents,rows.personalTopicPrefs),nested);
  const chatMembers=rows.chatDirectory?.map(person=>{
    const role=catalog[person.role]||defaultRoles.member;
    return {...person,role_label:person.is_owner?ownerTitle:role.title,role_area:person.is_owner?'all':role.area,is_lead:Boolean(person.is_owner||role.lead)};
  });
  return {...(archive&&{chat_archive:applyPreferences([archive],rows.personalTopicPrefs)[0]}),topics:topics.map(t=>({...t,kind:'topic',emoji:topicEmoji(t)})),rooms,
    ...(chatMembers&&{chat_members:chatMembers}),
    ...(viewer.is_owner&&viewer.active_format==='brew'?{topic_order_versions:{topic:orders.topic?.version||0,lead:orders.lead?.version||0}}:{})};
}
async function festChatSnapshot(db,viewer,region){
  const queries={...chatStatements(db,viewer,region,true,true),roles:roleRows(db)};
  const records=await db.batch(Object.values(queries));
  const rows=Object.fromEntries(Object.keys(queries).map((key,i)=>[key,records[i].results]));
  return chatSnapshot(rows,viewer,catalogFromRows(rows.roles));
}
async function state(env,viewer,day,region,branch=null,scoped=false,focus=null,includePins=true,alarmDay=null,materialCardsOnly=false,overview=false,includeChat=false,compact=false){
  const db=env.DB,fmt=viewer.active_format;
  if(fmt!=='brew'||!viewer.staff_access){
    const summary=viewer.is_owner&&viewer.staff_access?await applicationSummaryStatement(db,viewer.id).first():null;
    const notes=overview&&homeNotes(db,viewer);
    const chat=includeChat&&fmt==='fest'&&viewer.staff_access?await festChatSnapshot(db,viewer,region):{};
    return {viewer:{...viewer,personal_owner:personalOwner(viewer,env),expense_access:canUseExpenses(viewer)},day,region,...(notes?{home_notes:await list(notes)}:{}),topics:[],materials:[],tasks:[],members:[],completions:[],...(alarmDay?{alarm_completions:[]}:{}),...summary,...chat};
  }
  if(branch!==null)check(typeof branch==='string'&&branch.length>0&&branch.length<=80,'Сначала выберите точку.');
  // Older clients still receive the complete cards and task history.
  const refsOnly=compact&&materialCardsOnly&&scoped&&!focus;
  const taskScope=scoped?'(branch=? OR id=?)':'(? IS NULL OR branch=?)';
  const taskArgs=scoped?[branch,focus]:[branch,branch];
  // Batch the workspace reads into a single D1 round trip and read a consistent snapshot.
  const queries={
    ...chatStatements(db,viewer,region,materialCardsOnly,includeChat),
    materials:db.prepare('SELECT '+(refsOnly?'id,title,kind,area,sample':materialCardsOnly?'id,title,summary,kind,area,recipe_region,photo,file_type,sample,version':'*')+' FROM materials WHERE workspace=? ORDER BY updated_at DESC,rowid').bind(fmt),
    members:db.prepare(`SELECT id,name,role,joined_at,home_format,dual_access${canManageTeam(viewer)?',r.workplace,r.workplace_name,r.extra_workplaces':''},
      EXISTS(SELECT 1 FROM settings WHERE settings.id='owner/'||members.id) is_owner,
      ${avatarField('members.id')} avatar_version,${avatarField('members.id','profile',true)} avatar_revision
      FROM members JOIN staff_registration r ON r.member_id=members.id AND r.approval_status='approved'
      WHERE role<>'assistant' AND home_format IS NOT NULL AND (?=1 OR ${memberInWorkspace}) ORDER BY name COLLATE NOCASE`).bind(viewer.is_owner?1:0,fmt),
    news:newsStatement(db,fmt,null,3),
    roles:roleRows(db),
    ...(viewer.is_owner?{role_counts:db.prepare('SELECT role,count(*) count FROM members GROUP BY role')}:{}),
    locations:locationRows(db,fmt,true)
  };
  // With scoped tasks and no selected venue or focused task, both lists are empty.
  if(!scoped||branch!==null||focus){
    // Skip archived one-off tasks before materialising their descriptions.
    // The full diary still includes history. Recheck recurrence and scope below.
    const fields=refsOnly?'id,branch,title,time,start_date,repeat_mode,person_id,audience,area':
      'tasks.*,EXISTS(SELECT 1 FROM completions history WHERE history.task_id=tasks.id) AS has_completions';
    const dates=refsOnly?" AND (repeat_mode<>'once' OR start_date IN (?,?))":'';
    queries.tasks=db.prepare('SELECT '+fields+' FROM tasks WHERE workspace=? AND '+taskScope+dates+' ORDER BY time,title')
      .bind(fmt,...taskArgs,...(refsOnly?[day,alarmDay||day]:[]));
    queries.done=db.prepare(`SELECT c.task_id,c.day,c.member_id,c.done_at,m.name FROM completions c JOIN members m ON m.id=c.member_id
      JOIN tasks t ON t.id=c.task_id WHERE c.day ${alarmDay?'IN (?,?)':'=?'} AND t.workspace=? AND `+
      (scoped?'(t.branch=? OR t.id=?)':'(? IS NULL OR t.branch=?)')).bind(day,...(alarmDay?[alarmDay]:[]),fmt,...taskArgs);
  }
  if(overview){
    queries.home_tasks=homeTasks(db,viewer,day);
    const notes=homeNotes(db,viewer);
    if(notes)queries.home_notes=notes;
  }
  if(includePins)queries.pins=pinnedTopicsStatement(db,viewer);
  if(viewer.is_owner){
    queries.letters=db.prepare("SELECT COUNT(*) waiting FROM owner_letters l WHERE (SELECT side FROM owner_letter_messages WHERE letter_id=l.id ORDER BY seq DESC LIMIT 1)='employee'");
    queries.applications=applicationSummaryStatement(db,viewer.id);
  }
  const records=await db.batch(Object.values(queries));
  const rows=Object.fromEntries(Object.keys(queries).map((key,i)=>[key,records[i].results]));
  // Only cards with a photo need a revision for an in-memory thumbnail.
  if(materialCardsOnly&&!refsOnly){
    for(const card of rows.materials)if(!card.photo&&!card.file_type?.startsWith('image/'))delete card.version;
  }
  if(branch!==null)check(rows.locations.some(l=>l.id===branch),'Выберите действующую точку.');
  const catalog=catalogFromRows(rows.roles);
  const currentProfile=catalog[viewer.role]||{...defaultRoles.member,permissions:[],participates:false,archived:true};
  viewer={...viewer,profile:viewer.is_owner?{...currentProfile,title:ownerTitle,lead:true,area:'all',participates:true,permissions:Object.keys(roleFunctions)}:currentProfile};
  const visible=(rows.tasks||[]).filter(t=>inScope(t,viewer)&&(!refsOnly||onDay(t,day)||(alarmDay&&onDay(t,alarmDay)))),visibleIds=new Set(visible.map(t=>t.id));
  const directory=visibleRoles(canManageTeam(viewer)?catalog:Object.fromEntries(Object.values(catalog).filter(r=>!r.workspace||r.workspace===fmt).map(({id,title,area,lead})=>[id,{id,title,area,lead}])),fmt);
  const completions=[],alarmCompletions=[];
  for(const {day:completedDay,...done} of rows.done||[]){
    if(!visibleIds.has(done.task_id))continue;
    if(completedDay===day)completions.push(done);
    if(completedDay===alarmDay)alarmCompletions.push(done);
  }
  const sheet=scheduleRecipeArea(viewer)?undefined:googleSheetUrl(viewer.is_owner?env.OKTA_OWNER_SCHEDULE_URL:env.OKTA_STAFF_SCHEDULE_URL);
  const locations=rows.locations.filter(place=>!place.tasks_only).map(({tasks_only,...place})=>place);
  return {viewer:{...viewer,personal_owner:personalOwner(viewer,env),expense_access:canUseExpenses(viewer),locations,task_locations:rows.locations,schedule_sheet_url:sheet},day,region,...chatSnapshot(rows,viewer,catalog),...(materialCardsOnly?{material_cards_only:true}:{}),
    ...(refsOnly?{compact_state:true}:scoped?{task_branch:branch}:{}),
    ...(viewer.is_owner?{waiting_letters:rows.letters[0].waiting,...rows.applications[0]}:{}),
    ...(rows.home_tasks?{home_tasks:rows.home_tasks}:{}),...(rows.home_notes?{home_notes:rows.home_notes}:{}),
    materials:rows.materials,tasks:visible,news:newsResult(rows.news,3),pinned_topics:rows.pins||[],role_catalog:directory,...(viewer.is_owner?{archived_roles:archivedRolesFromRows(rows.roles).filter(r=>!r.workspace||r.workspace===fmt),role_counts:Object.fromEntries(rows.role_counts.map(row=>[row.role,row.count]))}:{}),
    members:rows.members.map(m=>{const r=catalog[m.role]||defaultRoles.member;return {...profileWorkplaces(m),role_label:m.is_owner?ownerTitle:r.title,dual_access:m.is_owner?1:m.dual_access,role_area:m.is_owner?'all':r.area,is_lead:Boolean(m.is_owner||r.lead)};}),
    completions,...(alarmDay?{alarm_completions:alarmCompletions}:{})};
}
async function requireRow(db,table,id,workspace,msg='Запись недоступна.'){
  const match=table==='members'?memberInWorkspace+" AND EXISTS(SELECT 1 FROM staff_registration r WHERE r.member_id=members.id AND r.approval_status='approved')":'workspace=?';
  const fields=table==='members'?"*, EXISTS(SELECT 1 FROM settings WHERE id='owner/'||members.id) AS is_owner":'*';
  const obj=await db.prepare('SELECT '+fields+' FROM '+table+' WHERE id=? AND '+match).bind(str(id,120),workspace).first();
  check(obj,msg,404);return obj;
}
const requireTopic=accessibleTopic;
export async function requireVenue(db,workspace,id,forTask=false){
  check(typeof id==='string'&&id.length>0&&id.length<=80,'Сначала выберите точку.');
  const venue=await db.prepare('SELECT id FROM venues WHERE workspace=? AND id=? AND (tasks_only=0 OR ?=1)').bind(workspace,id,Number(forTask)).first();
  check(venue,'Выберите действующую точку.',400);return venue.id;
}
async function makeFile(file){
  check(file&&typeof file.data==='string'&&file.data.length<=1840000,'Максимальный размер файла — 1,3 МБ.');
  const name=str(file.name,160);
  check(['application/pdf','image/jpeg','image/png','image/webp'].includes(file.type),'Поддерживаются PDF, JPEG, PNG и WebP.');
  let bytes;
  try{bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));}catch{throw new ApiError(400,'Файл повреждён.');}
  check(bytes.length>3&&bytes.length<=1350000,'Максимальный размер файла — 1,3 МБ.');
  await checkedMaterial(name,file.type,bytes);
  return {name,type:file.type,bytes:bytes.buffer};
}
export async function removeMaterial(db,v,b){
  const denied='Для вашей роли удаление этого материала закрыто.';
  const owner=Boolean(v.is_owner);
  check(owner||v.staff_access&&v.active_format==='brew'&&v.role!=='assistant',denied,403);
  const id=str(b.id,90);
  check(Number.isSafeInteger(b.version)&&b.version>0,'Откройте материал заново.');
  const old=await db.prepare('SELECT id,area,kind,version FROM materials WHERE id=? AND workspace=?').bind(id,v.active_format).first();
  check(old&&old.version===b.version,'Материал уже изменился. Откройте его заново.',409);
  if(!owner)check(['guide','checklist'].includes(old.kind)&&canRemoveMaterial(v,old.area,old.kind),denied,403);
  check(['guide','checklist'].includes(old.kind),'Материал уже изменился. Откройте его заново.',409);
  const material="SELECT id FROM materials WHERE id=? AND workspace=? AND version=? AND kind IN ('guide','checklist') AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?) OR "+documentRemoverWhereFor('materials.kind')+")";
  const args=[id,v.active_format,b.version,v.id,...documentWriterArgs(v)];
  const touched=await db.batch([
    db.prepare("UPDATE home_material_selections SET selection=(SELECT json_group_array(json(CASE WHEN json_extract(value,'$.source')='team' AND json_extract(value,'$.id') IN ("+material+") THEN NULL ELSE value END)) FROM json_each(selection)),version=version+1 WHERE EXISTS(SELECT 1 FROM json_each(selection) WHERE json_extract(value,'$.source')='team' AND json_extract(value,'$.id') IN ("+material+"))").bind(...args,...args),
    db.prepare('UPDATE messages SET material_id=NULL WHERE material_id IN ('+material+')').bind(...args),
    db.prepare('UPDATE tasks SET material_id=NULL WHERE material_id IN ('+material+')').bind(...args),
    db.prepare("UPDATE board_entries SET status='discarded' WHERE kind='guide-media' AND workspace=? AND branch IN ("+material+")").bind(v.active_format,...args),
    db.prepare('DELETE FROM materials WHERE id IN ('+material+')').bind(...args)
  ]);
  if(!touched.at(-1).meta.changes&&!owner)await recheckMaterialRemover(db,v,true);
  check(touched.at(-1).meta.changes,'Материал уже изменился. Откройте его заново.',409);
  return {id};
}
export async function saveMaterial(db,v,b,media=null){
  const area=pick(b.area,areas),kind=pick(b.kind,kinds);requireMaterialWriter(v,area,kind);
  const id=b.edit?str(b.id,90):token(b.id);
  const old=b.edit?await requireRow(db,'materials',id,v.active_format):null;
  if(old)requireMaterialWriter(v,old.area,old.kind);
  check(v.is_owner||v.role!=='sousChef'||['guide','checklist'].includes(kind)&&(!old||['guide','checklist'].includes(old.kind)),'Су-шеф может создавать и редактировать только кухонные инструкции и чек-листы.',403);
  check(kind!=='recipe' && old?.kind!=='recipe','Загрузка техкарт в приложение закрыта.',410);
  const title=str(b.title,100),summary=str(b.summary,360,false),ingredients=str(b.ingredients,6500,false),steps=materialBody(b.steps,14000),portion=str(b.yield_text,110,false);
  const file=b.file?await makeFile(b.file):null, remove=b.removeFile===true;
  if(old?.file_name&&(remove||file))check(v.is_owner,'Заменять или удалять имеющееся вложение может только владелец.',403);
  const hasContent=steps||ingredients||file||old?.file_name&&!remove||media;
  const retainedMedia=!hasContent&&old?.kind==='guide'&&kind==='guide'?await db.prepare(`SELECT f.id,f.object_key,f.entry_id FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id
    WHERE e.kind='guide-media' AND e.status='ready' AND e.branch=? AND e.workspace=? AND f.object_key IS NOT NULL ORDER BY e.id,f.position LIMIT 1`).bind(id,v.active_format).first():null;
  check(hasContent||retainedMedia,'Добавьте текст или прикрепите файл.');
  if(old?.file_name&&!file&&!remove){
    const retained=await db.prepare('SELECT contents FROM files WHERE material_id=?').bind(old.id).first('contents');
    check(retained,'Вложение нужно заменить или удалить.',415);
    await checkedMaterial(old.file_name,old.file_type,retained);
  }
  const fName=file?.name??(remove?null:old?.file_name??null), fType=file?.type??(remove?null:old?.file_type??null);
  const now=Date.now(), version=old?Number(b.version)+1:1;
  if(old)check(Number.isInteger(b.version)&&b.version===old.version,'Материал изменился. Откройте актуальную версию.',409);
  const binds=[title,area,kind,null,summary,ingredients,steps,portion,fName,fType,now,v.id];
  const writer=[...documentWriterArgs(v)];
  let writeGuard=documentWriterWhereFor(...new Set([kind,...(old?[old.kind]:[])]));
  if(media){
    check(media.files?.length&&media.files.every(f=>f.object_key),'Дождитесь загрузки всех файлов.',409);
    const checked=checkedUploadSet(media.id,media.files);
    writeGuard+=" AND EXISTS(SELECT 1 FROM board_entries WHERE id=? AND author=? AND workspace=? AND branch=? AND area=? AND signature=? AND kind='guide-media' AND status='draft') AND "+checked.sql;
    writer.push(media.id,v.id,v.active_format,id,area,media.signature,...checked.args);
  }
  if(retainedMedia){
    writeGuard+=` AND EXISTS(SELECT 1 FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id WHERE f.id=? AND f.object_key=? AND e.id=?
      AND e.branch=? AND e.workspace=? AND e.kind='guide-media' AND e.status='ready')`;
    writer.push(retainedMedia.id,retainedMedia.object_key,retainedMedia.entry_id,id,v.active_format);
  }
  const statements=[old?
    db.prepare('UPDATE materials SET title=?,area=?,kind=?,recipe_region=?,summary=?,ingredients=?,steps=?,yield_text=?,file_name=?,file_type=?,updated_at=?,editor=?,sample=0,version=version+1 WHERE id=? AND workspace=? AND version=? AND '+writeGuard).bind(...binds,id,v.active_format,b.version,...writer):
    db.prepare('INSERT OR IGNORE INTO materials(title,area,kind,recipe_region,summary,ingredients,steps,yield_text,file_name,file_type,updated_at,editor,id,workspace,version,sample) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0 WHERE '+writeGuard).bind(...binds,id,v.active_format,...writer)
  ];
  if(media)statements.push(db.prepare("UPDATE board_entries SET status='ready' WHERE id=? AND author=? AND workspace=? AND kind='guide-media' AND status='draft' AND changes()=1").bind(media.id,v.id,v.active_format));
  // changes() refers to the preceding write inside the atomic D1 batch.
  if(file) statements.push(db.prepare('INSERT OR REPLACE INTO files(material_id,contents) SELECT ?,? WHERE changes()=1').bind(id,file.bytes));
  else if(remove) statements.push(db.prepare('DELETE FROM files WHERE material_id=? AND changes()=1').bind(id));
  const res=await db.batch(statements);
  if(!changes(res[0])){
    await recheckMaterialWriter(db,v,true);
    if(old||media)throw new ApiError(409,'Материал изменился. Откройте актуальную версию.');
    const stored=await requireRow(db,'materials',id,v.active_format);
    check(stored.version===1&&stored.editor===v.id&&stored.title===title&&stored.area===area&&stored.kind===kind&&stored.recipe_region===null&&
      stored.summary===summary&&stored.ingredients===ingredients&&stored.steps===steps&&stored.yield_text===portion&&stored.file_name===fName&&stored.file_type===fType,
      'Материал с этим номером уже существует.',409);
    if(file)check(await db.prepare('SELECT 1 FROM files WHERE material_id=? AND contents=?').bind(id,file.bytes).first(),'У сохранённого материала другое вложение.',409);
  }
  return {id,version};
}
async function saveTask(db,v,b){
  const area=pick(b.area,areas);canEdit(v,'tasks.manage',area);
  const old=b.edit?await requireRow(db,'tasks',b.id,v.active_format):null;if(old)canEdit(v,'tasks.manage',old.area);
  const branch=await requireVenue(db,v.active_format,b.branch??old?.branch,true);
  const audience=b.person_id||b.audience==='everyone'?'everyone':str(b.audience,90);
  const catalog=visibleRoles(await roleCatalog(db),v.active_format);
  if(audience!=='everyone')check(Object.hasOwn(catalog,audience),'Выберите роль сотрудника.');
  if(b.person_id){
    const person=await requireRow(db,'members',b.person_id,v.active_format,'Сотрудник не найден.');
    const profile=catalog[person.role]||defaultRoles.member;
    check(canAssignTaskTo(v,profile.area,person.is_owner||profile.lead),'Выберите руководителя или сотрудника своего направления.',403);
  }else if(audience!=='everyone')check(canDo(v,'tasks.manage',catalog[audience].area),'Выберите роль своего направления.',403);
  if(b.material_id)await requireRow(db,'materials',b.material_id,v.active_format,'Материал не найден.');
  const date=b.start_date,time=b.time,repeat=pick(b.repeat_mode,repeats);
  check(validDay(date)&&typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time),'Проверьте дату и время.');
  const values=[branch,str(b.title,110),str(b.details,3000,false),area,audience,b.person_id||null,b.material_id||null,date,time,repeat,Date.now()];
  if(old){
    check(Number.isInteger(b.version),'Неизвестная версия.');
    const r=await db.prepare(`UPDATE tasks SET assignment_notice_at=CASE WHEN person_id IS ? THEN assignment_notice_at ELSE ? END,
      branch=?,title=?,details=?,area=?,audience=?,person_id=?,material_id=?,start_date=?,time=?,repeat_mode=?,updated_at=?,sample=0,version=version+1
      WHERE id=? AND version=? AND (branch IS NULL OR branch=? OR NOT EXISTS(SELECT 1 FROM completions WHERE task_id=tasks.id)) AND ${activeRoleSql('?')}`)
      .bind(b.person_id||null,b.person_id?Date.now():null,...values,old.id,b.version,branch,audience).run();
    if(!changes(r)&&old.branch&&old.branch!==branch&&await db.prepare('SELECT 1 FROM completions WHERE task_id=? LIMIT 1').bind(old.id).first())
      throw new ApiError(409,'У задачи уже есть отметки на этой точке. Для другой точки создайте отдельную задачу.');
    check(changes(r),'Задача изменилась. Откройте её ещё раз.',409);
    return {id:old.id,branch,start_date:date};
  }
  const id=token(b.id);await db.prepare(`INSERT OR IGNORE INTO tasks(branch,title,details,area,audience,person_id,material_id,start_date,time,repeat_mode,updated_at,id,workspace,sample,version,assignment_notice_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,0,1,? WHERE ${activeRoleSql('?')}`).bind(...values,id,v.active_format,b.person_id?Date.now():null,audience).run();
  const stored=await db.prepare('SELECT branch,title,details,area,audience,person_id,material_id,start_date,time,repeat_mode FROM tasks WHERE id=?').bind(id).first();
  const fields=['branch','title','details','area','audience','person_id','material_id','start_date','time','repeat_mode'];
  check(stored&&fields.every((field,i)=>stored[field]===values[i]),'Задача с этим номером уже сохранена с другими параметрами.',409);
  return {id,branch,start_date:date};
}
async function mutate(action,b,db,v,chatFile=null){
  if(action==='topic/order')return saveTopicOrder(db,v,b);
  if(action==='role')return assignRole(db,v,b);
  if(action==='role/archive')return setRoleArchived(db,v,b);
  if(action==='role/profile')return saveRoleProfile(db,v,b);
  if(['topic/pin','message/pin','message/news'].includes(action))return setChatMark(db,v,action,b);
  if(action==='group-topic')return saveGroupTopic(db,v,b);
  if(action==='group-topic/pin')return setGroupTopicPin(db,v,b);
  if(action==='group-topic/order')return saveGroupTopicOrder(db,v,b);
  if(action==='direct/group-member')return changeGroupMember(db,v,b);
  if(action==='direct/group'||action==='direct/group-invite')return savePrivateGroup(db,v,b,action==='direct/group-invite');
  if(action==='direct')return openDirect(db,v,b.person_id);
  if(action==='topic'){
    const denied='Создавать темы могут руководители с правом на создание тем.';
    check(canDo(v,'topics.create'),denied,403);
    const kind=b.kind===undefined?'topic':pick(b.kind,{topic:true,lead:true});
    const leadership=kind==='lead';
    check(!leadership||b.region===undefined||b.region==='global','Темы руководства общие для всех городов.');
    const region=leadership?'global':pick(b.region||v.region,chatRegions);
    const requestId=token(b.id),leadId='lead:'+v.active_format+':'+requestId;
    const id=leadership?leadId:requestId;
    const area = pick(b.area, areas);
    const emoji = b.emoji == null ? topicEmoji({ area }) : str(b.emoji, 64);
    check(validTopicEmoji(emoji), 'Выберите один эмодзи для темы.');
    if(b.official===true)throw blockedBulletinWrite('Новости публикуются в теме руководства «Новости и обновления».');
    const title=str(b.title,80),description=str(b.description,300,false);
    // Keep the role and approval checked for this request valid at the write, including retries.
    const actor=`SELECT 1 FROM members p LEFT JOIN role_profiles r ON r.id=p.role
      WHERE p.id=? AND p.active_format=? AND p.role=? AND COALESCE(r.version,0)=?
        AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)) AND ${chatMember} AND NOT EXISTS(SELECT 1 FROM settings WHERE id=${roomExclusionKey('p.id','?')})`;
    let actorArgs=[v.id,v.active_format,v.role,roleProfile(v).version,Number(Boolean(v.is_owner)),id];
    // Reserve all historical IDs for this request in the same statement,
    // including a retry after the sender has changed formats.
    const aliases=[requestId,'lead:brew:'+requestId,'lead:fest:'+requestId];
    const insert=()=>db.prepare(`INSERT INTO topics(id,title,description,area,emoji,created_at,author,workspace,region,kind)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(${actor}) AND NOT EXISTS(SELECT 1 FROM topics WHERE id IN (?,?,?)) ON CONFLICT(id) DO NOTHING`)
      .bind(id,title,description,area,emoji,Date.now(),v.id,v.active_format,region,kind,...actorArgs,...aliases).run();
    const conflict='Права изменились. Проверьте доступ и повторите попытку.';
    async function currentAuthority(){
      const current=await db.prepare(`SELECT p.role,EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id) AS is_owner
        FROM members p WHERE p.id=? AND p.active_format=? AND ${chatMember} AND NOT EXISTS(SELECT 1 FROM settings WHERE id=${roomExclusionKey('p.id','?')})`).bind(v.id,v.active_format,id).first();
      check(current&&current.role===v.role&&Boolean(current.is_owner)===Boolean(v.is_owner),denied,403);
      const profile=await findRole(db,v.role);
      check(profile&&canDo({...v,profile},'topics.create'),denied,403);
      return profile;
    }
    let inserted=await insert();
    if(!changes(inserted)&&!await db.prepare(actor).bind(...actorArgs).first()){
      // Retry the same identity once, only while the original actor, role,
      // approval, owner status and workspace still satisfy the guarded write.
      const profile=await currentAuthority();
      actorArgs=[v.id,v.active_format,v.role,profile.version,Number(Boolean(v.is_owner)),id];
      inserted=await insert();
      if(!changes(inserted)&&!await db.prepare(actor).bind(...actorArgs).first()){
        // A real revocation remains forbidden; only an otherwise authorized
        // actor may receive a revision conflict. There is no third attempt.
        await currentAuthority();
        throw new ApiError(409,conflict);
      }
    }
    let savedId=id;
    if(!changes(inserted)){
      const existing=await db.prepare(`SELECT t.id FROM topics t JOIN members p ON p.id=?
        WHERE t.id IN (?,?,?) AND t.region=? AND t.kind=? AND t.author=? AND t.title=? AND t.description=? AND t.area=? AND t.emoji=?
          AND ${chatRoomAccess} AND EXISTS(${actor})
        ORDER BY t.id=? DESC,t.id LIMIT 1`)
        .bind(v.id,...aliases,region,kind,v.id,title,description,area,emoji,...actorArgs,id).first();
      check(existing,'Не удалось повторить создание темы. Обновите список тем.',409);
      savedId=existing.id;
    }
    return leadership?{id:savedId,region,kind}:{id:savedId,region};
  }
  if(action==='topic/move'){
    check(canDo(v,'topics.move'),'Для вашей роли перенос тем закрыт.',403);
    const current=await requireTopic(db,b.id,v),region=pick(b.region,chatRegions);
    check(current.kind==='topic'&&current.region!=='both','Эта тема доступна в обеих вкладках.',409);
    await updateTopicPlacement(db,v,current,{region});
    return {id:current.id,region};
  }
  if(action==='message/edit'){
    const thread=await requireTopic(db,b.topic_id,v);
    await requireCustomSticker(db,v,b.body);
    return editChatMessage(db,v,thread,b);
  }
  if(action==='message'){
    const thread=await requireTopic(db,b.topic_id,v);
    checkNewsWriter(thread,v);
    if(thread.kind==='direct'){
      const peer=thread.peer_a===v.id?thread.peer_b:thread.peer_a;
      check(await db.prepare('SELECT p.id FROM members p WHERE p.id=? AND '+chatMember).bind(peer).first(),'Собеседнику больше недоступен чат.',403);
    }
    const body=str(b.body,4000,false);check(body||b.material_id||chatFile,'Напишите сообщение или прикрепите файл.');
    await requireCustomSticker(db,v,body,false,b.token,thread.id);
    if(b.material_id){
      check(thread.workspace==='brew'&&v.active_format==='brew','Для техкарт используйте рабочие разделы формата.',403);
      await requireRow(db,'materials',b.material_id,v.active_format);
    }
    return saveChatMessage(db,v,thread,token(b.token),body,b.material_id||null,b.mentions??[],chatFile,null,b.reply_to??null,null,b.reply_part??null);
  }
  if(action==='read'){
    const seq=Number(b.seq);check(Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
    const topic=await requireTopic(db,b.topic_id,v);
    const region=topic.kind==='topic'?v.region:'global';
    const view=roomMessageView(topic);
    // A single-city topic can move or exclude this reader between requireTopic
    // and the batch. Recheck inside every write, including the notification.
    const movable=topic.kind==='topic'&&topic.region!=='both'&&!topic.department_access;
    // Explicit bulk reads acknowledge exactly the snapshot behind the button.
    // Re-check the viewer, membership and city in the batch, including for
    // private groups, department rooms and the leadership news mirror.
    const strict=b.all===true||movable;
    const visible=strict?`SELECT m.seq FROM topics t JOIN members p ON p.id=? AND p.active_format=?
      JOIN messages m ON m.topic_id=? AND m.seq=? WHERE t.id=? AND t.workspace=? AND t.region=?
      AND (CASE WHEN t.kind='department' THEN 'topic' ELSE t.kind END)=?
      AND t.department_access IS ? AND ${chatRoomAccess} AND ${cityMessage('t.region')}${view.filter}`:
      `SELECT m.seq FROM messages m WHERE m.seq=? AND m.topic_id=? AND ${cityMessage()}${view.filter}`;
    const args=strict?[v.id,v.active_format,view.id,seq,topic.id,topic.workspace,topic.region,topic.kind,topic.department_access,region]:
      [seq,view.id,topic.region,region];
    const markRead=(room,scope)=>db.prepare(`INSERT INTO regional_reads(topic_id,member_id,region,through_seq)
      SELECT ?,?,?,seq FROM (${visible}) WHERE 1
      ON CONFLICT(topic_id,member_id,region) DO UPDATE SET through_seq=excluded.through_seq
        WHERE excluded.through_seq>regional_reads.through_seq`).bind(room,v.id,scope,...args);
    const [allowed]=await db.batch([
      ...(strict?[db.prepare(visible).bind(...args)]:[]),
      markRead(view.id,region),
      ...(typeof b.marker==='string'?[db.prepare(`DELETE FROM board_entries WHERE kind='chat-unread'
        AND author=? AND area=? AND day=? AND signature=? AND CAST(branch AS INTEGER)<=? AND EXISTS (${visible})`)
        .bind(v.id,topic.id,region,b.marker,seq,...args)]:[]),
      ...(topic.id===announcementRoom?[markRead(announcementRoom,'global')]:[]),
      db.prepare(`UPDATE message_mentions SET read_at=? WHERE member_id=? AND read_at IS NULL AND message_seq<=?
        AND EXISTS (SELECT 1 FROM messages m WHERE m.seq=message_mentions.message_seq
          AND m.topic_id=?${view.filter} AND ${cityMessage()})
        AND EXISTS (${visible})`).bind(Date.now(),v.id,seq,view.id,topic.region,region,...args)
    ]);
    if(strict)check(allowed.results.length,'Сообщение недоступно.',404);
    return {};
  }
  if(action==='material')return saveMaterial(db,v,b);
  if(action==='task')return saveTask(db,v,b);
  if(action==='done'){
    const t=await requireRow(db,'tasks',b.id,v.active_format);check(inScope(t,v),'Эта задача назначена другому сотруднику.',403);
    check(validDay(b.day)&&b.day<=cafeDay()&&onDay(t,b.day),'Задачу можно отметить в день выполнения или позже.');
    const branch=b.branch===undefined?t.branch:b.branch;
    check(branch===t.branch,'Точка задачи изменилась. Обновите расписание.',409);
    if(b.done===true){
      const saved=await db.prepare('INSERT OR IGNORE INTO completions(task_id,day,member_id,done_at) SELECT id,?,?,? FROM tasks WHERE id=? AND branch IS ?')
        .bind(b.day,v.id,Date.now(),t.id,branch).run();
      if(!changes(saved))check(await db.prepare('SELECT 1 FROM tasks WHERE id=? AND branch IS ?').bind(t.id,branch).first(),'Точка задачи изменилась. Обновите расписание.',409);
    }
    else if(b.done===false){
      const lead=canDo(v,'tasks.manage',t.area)?1:0;
      const found=await db.prepare('SELECT member_id FROM completions WHERE task_id=? AND day=?').bind(t.id,b.day).first();
      check(!found||lead||found.member_id===v.id,'Отменить отметку может её автор или руководитель.',403);
      await db.prepare('DELETE FROM completions WHERE task_id=? AND day=? AND (member_id=? OR ?=1)').bind(t.id,b.day,v.id,lead).run();
    }else throw new ApiError(400,'Неизвестная отметка.');
    return {};
  }
  if(action==='removeTask'){
    const t=await requireRow(db,'tasks',b.id,v.active_format);canEdit(v,'tasks.delete',t.area);
    const r=await db.prepare('DELETE FROM tasks WHERE id=? AND version=?').bind(t.id,Number(b.version)).run();
    check(changes(r),'Задача изменилась. Откройте её ещё раз.',409);return {};
  }
  if(action==='profile'){
    const {name,...places}=b,displayName=str(name,80);
    if(Object.keys(places).length)return saveWorkplace(db,v,places,displayName);
    await db.prepare('UPDATE members SET name=? WHERE id=?').bind(displayName,v.id).run();
    return {};
  }
  throw new ApiError(404,'Действие не найдено.');
}
export {memberFor,state,requireRow,requireTopic,mutate};
