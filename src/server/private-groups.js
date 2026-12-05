import {roleProfile} from '../roles.js';
import {brewMember,privateGroupKey} from './conversations.js';
import {check,str,token} from './common.js';

export async function savePrivateGroup(db,viewer,input,invite=false){
  check(viewer.active_format==='brew'&&viewer.staff_access,'Для вашей должности создание групп закрыто.',403);
  const title=invite?'':str(input.title,80);
  const id=invite?str(input.id,100):'dmgroup:'+token(input.id);
  check(Array.isArray(input.members)&&input.members.length>0&&input.members.length<=100,'Выберите от одного до 100 коллег.');
  const members=[...new Set([viewer.id,...input.members.map(person=>str(person,200))])].sort();
  check(members.length>=2,'Выберите хотя бы одного коллегу.');
  const roster=JSON.stringify(members);
  const eligible=`SELECT p.id FROM members p JOIN json_each(?) j ON j.value=p.id WHERE ${brewMember}`;
  const actor=`SELECT p.id FROM members p LEFT JOIN role_profiles r ON r.id=p.role WHERE p.id=? AND p.active_format='brew'
    AND p.role=? AND COALESCE(r.version,0)=? AND ${brewMember}
    AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))`;
  const actorArgs=[viewer.id,viewer.role,roleProfile(viewer).version,Number(Boolean(viewer.is_owner))];
  const checked=`EXISTS(${actor}) AND (SELECT COUNT(*) FROM (${eligible}))=?`;
  const scope=[...actorArgs,roster,members.length];
  const owner="SELECT 1 FROM topics WHERE id=? AND workspace='brew' AND kind='private_group' AND author=?";
  const markers=`INSERT OR IGNORE INTO settings(id) SELECT ${privateGroupKey('requested.value','?')} FROM json_each(?) requested`;
  const changes=invite?[db.prepare(markers+` WHERE EXISTS(${owner}) AND ${checked}`).bind(id,roster,id,viewer.id,...scope)]:
    [db.prepare(`INSERT INTO topics(id,title,description,area,emoji,author,created_at,workspace,region,kind)
      SELECT ?,?,'','all','👥',?,?,'brew','global','private_group' WHERE ${checked} ON CONFLICT(id) DO NOTHING`)
      .bind(id,title,viewer.id,Date.now(),...scope),
    db.prepare(markers+' WHERE changes()=1').bind(id,roster)];
  const result=await db.batch([...changes,db.prepare(`SELECT 1 WHERE ${checked}`).bind(...scope),
    db.prepare(owner+(invite?'':' AND title=?')).bind(id,viewer.id,...invite?[]:[title]),
    db.prepare(`SELECT COUNT(*) n FROM json_each(?) requested JOIN settings marker ON marker.id=${privateGroupKey('requested.value','?')}`).bind(roster,id)]);
  check(result.at(-3).results.length,'Участник недоступен. Обновите список сотрудников.',409);
  check(result.at(-2).results.length&&result.at(-1).results[0].n===members.length,'Группа недоступна или её состав изменился.',invite?403:409);
  return {id,kind:'private_group'};
}
