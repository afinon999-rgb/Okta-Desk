import {captureGroupOrder,inviteMembership,leaveMembership,newMembershipOrder} from './group-membership.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {roleProfile} from '../roles.js';
import {groupCreator,chatMember,privateGroupKey} from './conversations.js';
import {check,str,token} from './common.js';

export async function savePrivateGroup(db,viewer,input,invite=false){
  check(viewer.staff_access,'Для вашей должности создание групп закрыто.',403);
  const title=invite?'':str(input.title,80);
  const id=invite?str(input.id,100):'dmgroup:'+token(input.id);
  check(Array.isArray(input.members)&&input.members.length>0&&input.members.length<=100,'Выберите от одного до 100 коллег.');
  const members=[...new Set([viewer.id,...input.members.map(person=>str(person,200))])];
  check(members.length>=2,'Выберите хотя бы одного коллегу.');
  const roster=JSON.stringify(members);
  const eligible=`SELECT p.id FROM members p JOIN json_each(?) j ON j.value=p.id WHERE ${chatMember}`;
  const actor=`SELECT p.id FROM members p LEFT JOIN role_profiles r ON r.id=p.role WHERE p.id=? AND p.active_format=?
    AND p.role=? AND COALESCE(r.version,0)=? AND ${chatMember}
    AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))`;
  const actorArgs=[viewer.id,viewer.active_format,viewer.role,roleProfile(viewer).version,Number(Boolean(viewer.is_owner))];
  const checked=`EXISTS(${actor}) AND (SELECT COUNT(*) FROM (${eligible}))=?`;
  const scope=[...actorArgs,roster,members.length];
  const authority=`SELECT 1 FROM topics parent WHERE id=? AND workspace='brew' AND kind='private_group'
    AND EXISTS(SELECT 1 FROM settings WHERE id=${privateGroupKey('?','parent.id')})
    AND (${groupCreator('parent')}=? OR EXISTS(SELECT 1 FROM settings WHERE id='private-group-admin/'||hex(?)||'/'||parent.id))`;
  const owner=authority+`
    AND (COALESCE((SELECT id FROM settings WHERE id>='private-group-version/'||hex(parent.id)||'/' AND id<'private-group-version/'||hex(parent.id)||'0'),'')=?
      OR ?=1 AND NOT EXISTS(SELECT 1 FROM settings WHERE id='private-group-revoked/'||parent.id))`;
  const ownerArgs=[id,viewer.id,viewer.id,viewer.id,str(input.version??'',250,0),Number(input.version===undefined)];
  const markers=`INSERT OR IGNORE INTO settings(id) SELECT ${privateGroupKey('requested.value','?')} FROM json_each(?) requested`;
  if(invite){
    const next='private-group-version/'+BufferlessHex(id)+'/'+crypto.randomUUID();
    const result=await db.batch([
      db.prepare(`INSERT INTO settings(id) SELECT ? WHERE EXISTS(${owner}) AND ${checked}`).bind(next,...ownerArgs,...scope),
      ...inviteMembership(db,id,next,roster),
      db.prepare(markers+' WHERE EXISTS(SELECT 1 FROM settings WHERE id=?)').bind(id,roster,next),
      db.prepare("DELETE FROM settings WHERE id>='private-group-version/'||hex(?)||'/' AND id<'private-group-version/'||hex(?)||'0' AND id<>? AND EXISTS(SELECT 1 FROM settings WHERE id=?)").bind(id,id,next,next),
      db.prepare('SELECT 1 WHERE EXISTS('+authority+')').bind(id,viewer.id,viewer.id,viewer.id)
    ]);
    check(result.at(-1).results.length,'Приглашать участников может создатель или администратор группы.',403);
    check(result[0].meta.changes,'Группа недоступна или её состав изменился. Обновите группу.',409);
    return {id,kind:'private_group'};
  }
  const changes=
    [db.prepare(`INSERT INTO topics(id,title,description,area,emoji,author,created_at,workspace,region,kind)
      SELECT ?,?,'','all','👥',?,?,'brew','global','private_group' WHERE ${checked} ON CONFLICT(id) DO NOTHING`)
      .bind(id,title,viewer.id,Date.now(),...scope),
    newMembershipOrder(db,id,roster),
    db.prepare(markers+' WHERE changes()=1').bind(id,roster)];
  const result=await db.batch([...changes,db.prepare(`SELECT 1 WHERE ${checked}`).bind(...scope),
    db.prepare(`SELECT 1 FROM topics t WHERE id=? AND workspace='brew' AND kind='private_group' AND ${groupCreator('t')}=? AND title=?`).bind(id,viewer.id,title),
    db.prepare(`SELECT COUNT(*) n FROM json_each(?) requested JOIN settings marker ON marker.id=${privateGroupKey('requested.value','?')}`).bind(roster,id)]);
  check(result.at(-3).results.length,'Участник недоступен. Обновите список сотрудников.',409);
  check(result.at(-2).results.length&&result.at(-1).results[0].n===members.length,'Группа недоступна или её состав изменился.',409);
  return {id,kind:'private_group'};
}

// All changes are gated inside the batch; no read-then-write authorization window.
export async function changeGroupMember(db,viewer,input){
  check(typeof input.version==='string','Обновите состав группы.',409);
  const id=str(input.id,100),target=str(input.target,200),operation=str(input.operation,20),version=str(input.version??'',250,0);
  check(['admin','member','remove','leave'].includes(operation),'Неизвестное действие.');
  const removing=operation==='remove'||operation==='leave';
  const key='private-group-admin/'+BufferlessHex(target)+'/'+id;
  const allowed=`EXISTS(SELECT 1 FROM topics t JOIN members p ON p.id=? JOIN members target ON target.id=?
    WHERE t.id=? AND t.workspace='brew' AND t.kind='private_group' AND ${chatMember}
    AND EXISTS(SELECT 1 FROM settings WHERE id=${privateGroupKey('p.id','t.id')})
    AND EXISTS(SELECT 1 FROM settings WHERE id=${privateGroupKey('target.id','t.id')})
    AND target.id IS NOT ${groupCreator('t')}
    AND CASE WHEN ?='leave' THEN target.id=p.id ELSE
      target.id<>p.id AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||target.id)
      AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id) OR ${groupCreator('t')}=p.id AND (?<>'remove' OR NOT EXISTS(SELECT 1 FROM settings WHERE id='private-group-admin/'||hex(target.id)||'/'||t.id))
        OR (?='remove' AND (p.role IN ('manager','barChef','kitchenChef') OR EXISTS(SELECT 1 FROM settings WHERE id='private-group-admin/'||hex(p.id)||'/'||t.id)
          AND NOT EXISTS(SELECT 1 FROM settings WHERE id='private-group-admin/'||hex(target.id)||'/'||t.id))))
    END
    AND ${formatActor}
    AND COALESCE((SELECT id FROM settings WHERE id>='private-group-version/'||hex(t.id)||'/' AND id<'private-group-version/'||hex(t.id)||'0'),'')=?)`;
  const args=[viewer.id,target,id,operation,operation,operation,...formatActorArgs(viewer),version];
  const next='private-group-version/'+BufferlessHex(id)+'/'+crypto.randomUUID();
  const results=await db.batch([
    db.prepare(`INSERT INTO settings(id) SELECT ? WHERE ${allowed}`).bind(next,...args),
    db.prepare("DELETE FROM settings WHERE id>='private-group-version/'||hex(?)||'/' AND id<'private-group-version/'||hex(?)||'0' AND id<>? AND EXISTS(SELECT 1 FROM settings WHERE id=?)").bind(id,id,next,next),
    ...(removing?leaveMembership(db,target,{id,next}):[captureGroupOrder(db,id,next)]),
    db.prepare("DELETE FROM settings WHERE id=? AND EXISTS(SELECT 1 FROM settings WHERE id=?)").bind(key,next),
    ...(operation==='admin'?[db.prepare('INSERT OR IGNORE INTO settings(id) SELECT ? WHERE EXISTS(SELECT 1 FROM settings WHERE id=?)').bind(key,next)]:[]),
    ...(removing?[
      db.prepare(`UPDATE scheduled_direct_messages SET body='',cancelled_at=?,due_at=max(due_at,?)
        WHERE author=? AND cancelled_at=0 AND topic_id IN (SELECT id FROM topics WHERE id=? OR parent_id=?)
        AND EXISTS(SELECT 1 FROM settings WHERE id=?)`).bind(Date.now(),Date.now()+86400000,target,id,id,next),
      db.prepare("DELETE FROM board_entries WHERE kind='chat-unread' AND author=? AND area IN (SELECT id FROM topics WHERE id=? OR parent_id=?) AND EXISTS(SELECT 1 FROM settings WHERE id=?)").bind(target,id,id,next),
      db.prepare(`DELETE FROM settings WHERE id=${privateGroupKey('?','?')} AND EXISTS(SELECT 1 FROM settings WHERE id=?)`).bind(target,id,next),
      db.prepare("INSERT OR IGNORE INTO settings(id) SELECT 'private-group-revoked/'||? WHERE EXISTS(SELECT 1 FROM settings WHERE id=?)").bind(id,next)
    ]:[])
  ]);
  check(results[0].meta.changes,'Состав или права изменились. Обновите группу.',409);
  return {version:next};
}
function BufferlessHex(value){return Array.from(new TextEncoder().encode(value),byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase();}
