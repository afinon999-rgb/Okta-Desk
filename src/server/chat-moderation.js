import {commonChatId} from '../topics.js';
import {canDo,defaultRoles,isLeader,roleProfile} from '../roles.js';
import {avatarField,check,list,str} from './common.js';
import {accessibleTopic,brewMember,chatAudience} from './conversations.js';

const defaults=JSON.stringify(Object.fromEntries(Object.entries(defaultRoles).map(([id,{title,lead,area}])=>[id,{title,lead,area}])));
const durations={hour:3600000,day:86400000,unlimited:null,off:0};
const mutedMessage='В этом чате для вас ограничена отправка сообщений.';
const current="(mute.until IS NULL OR mute.until > (julianday('now')-2440587.5)*86400000)";
const restrictable="NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||mute.member_id)";
function scope(topic,region){
  return topic.kind==='topic'&&topic.region==='both'&&!topic.department_access?region:'global';
}

// SQL callers join the actual destination topic as t. A single-region topic keeps
// its restriction if moved. The two conversations in a shared topic are separate.
export function mayPostSql(sender,region){
  return `t.id<>'${commonChatId}' AND NOT EXISTS (SELECT 1 FROM chat_mutes mute WHERE mute.topic_id=t.id AND mute.member_id=${sender}
    AND mute.region=CASE WHEN t.kind='topic' AND t.region='both' AND t.department_access IS NULL THEN ${region} ELSE 'global' END AND ${current} AND ${restrictable})`;
}
export function canModerateTopic(v,t){
  return v.staff_access&&isLeader(v)&&canDo(v,'chat.mute')&&(t.kind==='topic'||t.kind==='lead'&&v.is_owner);
}
export function activeMuteStatement(db,id,topic,region){
  return db.prepare(`SELECT mute.until FROM chat_mutes mute
    WHERE mute.topic_id=? AND mute.region=? AND mute.member_id=? AND ${current} AND ${restrictable}`)
    .bind(topic.id,scope(topic,region),id);
}
export async function assertChatCanPost(db,id,topic,region){
  check(topic.id!==commonChatId,'Архив доступен только для чтения.',403);
  if(topic.kind!=='direct')check(!await activeMuteStatement(db,id,topic,region).first(),mutedMessage,403);
}


// Re-evaluate the same eligibility inside the final write. A role or approval
// can change while an open moderator dialog is waiting for its request to run.
function eligible(v,t){
  const profile=roleProfile(v);
  const area="COALESCE(r.area,json_extract(d.value,'$.area'),'all')";
  const sql=`FROM topics t CROSS JOIN members p
    LEFT JOIN role_profiles r ON r.id=p.role LEFT JOIN json_each(?) d ON d.key=p.role
    LEFT JOIN chat_mutes mute ON mute.topic_id=t.id AND mute.region=? AND mute.member_id=p.id
    WHERE t.id=? AND (t.kind='lead' OR t.kind IN ('topic','department') AND t.region IN ('both',?))
      AND p.id<>? AND ${chatAudience}
      AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)
      AND (?=1 OR (t.kind IN ('topic','department') AND COALESCE(r.lead,json_extract(d.value,'$.lead'),0)=0
        AND (?='all' OR ${area}=? OR (?='kitchen' AND ${area}='service'))))
      AND EXISTS(SELECT 1 FROM (SELECT p.* FROM members p WHERE ${brewMember}) actor
        LEFT JOIN role_profiles actor_role ON actor_role.id=actor.role
        WHERE actor.id=? AND actor.active_format='brew' AND actor.role=? AND COALESCE(actor_role.version,0)=?
          AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||actor.id)))`;
  return {sql,args:[defaults,scope(t,v.region),t.id,v.region,v.id,Number(v.is_owner),profile.area,profile.area,profile.area,
    v.id,v.role,profile.version,Number(v.is_owner)]};
}
export async function moderationRoster(db,v,id){
  const topic=await accessibleTopic(db,id,v);
  check(canModerateTopic(v,topic),'Управление ограничениями в этом чате недоступно.',403);
  const {sql,args}=eligible(v,topic);
  const members=await list(db.prepare(`SELECT p.id,p.name,${avatarField('p.id')} avatar_version,COALESCE(r.title,json_extract(d.value,'$.title'),'Сотрудник') AS role_label,
    COALESCE(mute.version,0) AS version,mute.until,(mute.version IS NOT NULL AND ${current}) AS active `+sql+
    ' ORDER BY active DESC,p.name COLLATE NOCASE,p.id').bind(...args));
  return {members:members.map(({active,until,...member})=>({...member,mute:active?{until}:null}))};
}
export async function setChatMute(db,v,body){
  const topic=await accessibleTopic(db,body.topic_id,v);
  check(canModerateTopic(v,topic),'Управление ограничениями в этом чате недоступно.',403);
  const id=str(body.member_id,200),version=body.version;
  check(Number.isSafeInteger(version)&&version>=0&&version<Number.MAX_SAFE_INTEGER,'Обновите список сотрудников.');
  check(typeof body.duration==='string'&&Object.hasOwn(durations,body.duration),'Выберите срок ограничения.');
  const duration=durations[body.duration],until=duration?Date.now()+duration:duration;
  const {sql,args}=eligible(v,topic),region=scope(topic,v.region);
  // Keep an off/expired row's version, so stale requests cannot revive it.
  const result=await db.prepare(`INSERT INTO chat_mutes(topic_id,region,member_id,moderator_id,until,version)
    SELECT t.id,?,p.id,?,?,? `+sql+` AND p.id=? AND COALESCE(mute.version,0)=?
    ON CONFLICT(topic_id,region,member_id) DO UPDATE SET
      moderator_id=excluded.moderator_id,until=excluded.until,version=excluded.version`)
    .bind(region,v.id,until,version+1,...args,id,version).run();
  if(!result.meta.changes){
    check(await db.prepare('SELECT p.id '+sql+' AND p.id=?').bind(...args,id).first(),'Нельзя изменить ограничения этого сотрудника.',403);
    check(false,'Ограничение изменилось. Обновите список сотрудников.',409);
  }
  return {member_id:id,mute:body.duration==='off'?null:{until},version:version+1};
}
