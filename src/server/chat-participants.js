import {accessibleTopic,chatAudience,originalChatAudience,managedRoom,roomExclusionKey} from './conversations.js';
import {check,list,str} from './common.js';
const owner=id=>`EXISTS(SELECT 1 FROM settings WHERE id='owner/'||${id})`;
const actor=`EXISTS(SELECT 1 FROM members actor WHERE actor.id=? AND (actor.role='manager' OR ${owner('actor.id')})
  AND NOT EXISTS(SELECT 1 FROM settings WHERE id='room-excluded/'||hex(actor.id)||'/'||t.id)
  AND (actor.active_format='brew' OR t.id='formats-common')
  AND actor.role NOT IN ('assistant','removed') AND EXISTS(SELECT 1 FROM staff_registration WHERE member_id=actor.id AND approval_status='approved')
  AND (${owner('actor.id')} OR (p.role<>'manager' AND NOT ${owner('p.id')})) AND actor.id<>p.id)`;
const base=`FROM topics t CROSS JOIN members p WHERE t.id=? AND ${managedRoom} AND ${originalChatAudience}`;
export async function roomParticipants(db,v,id){
  const topic=await accessibleTopic(db,id,v);
  check(['topic','department','lead'].includes(topic.kind),'Участники этого чата недоступны.',404);
  if(!v.is_owner&&v.role!=='manager'){
    const members=await list(db.prepare('SELECT p.id,p.name,p.role '+base.replace(originalChatAudience,chatAudience)+' ORDER BY p.name COLLATE NOCASE').bind(id));
    return {count:members.length,members};
  }
  const members=await list(db.prepare(`SELECT p.id,p.name,p.role,${owner('p.id')} AS is_owner,
    EXISTS(SELECT 1 FROM settings WHERE id=${roomExclusionKey('p.id','t.id')}) excluded,
    (NOT ${owner('p.id')} AND ${actor}) AS manageable `+base+' ORDER BY p.name COLLATE NOCASE,p.id').bind(v.id,id));
  check(members.length,'Участники этого чата недоступны.',404);
  const manage=v.is_owner||v.role==='manager';
  return {count:members.filter(p=>!p.excluded).length,members:manage?members:[]};
}
export async function setRoomParticipant(db,v,b){
  const topic=await accessibleTopic(db,b.topic_id,v),id=str(b.member_id,200);
  check(typeof b.excluded==='boolean','Укажите действие.');
  const eligible=base+` AND p.id=? AND NOT ${owner('p.id')} AND ${actor}`;
  const args=[topic.id,id,v.id];
  if(b.excluded){
    const now=Date.now();
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO settings(id) SELECT ${roomExclusionKey('p.id','t.id')} `+eligible).bind(...args),
      db.prepare(`UPDATE scheduled_direct_messages SET body='',cancelled_at=?,due_at=max(due_at,?)
        WHERE topic_id=? AND author=? AND cancelled_at=0 AND changes()=1`).bind(now,now+86400000,topic.id,id)
    ]);
  }else await db.prepare(`DELETE FROM settings WHERE id IN (SELECT ${roomExclusionKey('p.id','t.id')} `+eligible+')').bind(...args).run();
  check(await db.prepare('SELECT p.id '+eligible).bind(...args).first(),'Нельзя изменить доступ этого участника.',403);
  return {ok:true};
}
export async function roomParticipantCount(db,v,id){
  return db.prepare('SELECT COUNT(*) AS count FROM topics t CROSS JOIN members p WHERE t.id=? AND '+managedRoom+' AND '+chatAudience).bind(id).first('count');
}
