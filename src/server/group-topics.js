import {canParticipate,roleProfile} from '../roles.js';
import {validTopicEmoji} from '../topics.js';
import {changes,check,str,token} from './common.js';
import {accessibleTopic,brewMember,privateGroupKey} from './conversations.js';
import {participationSql} from './role-profiles.js';

const orderKind=parent=>'group:'+parent;

function currentActor(viewer,parent='parent'){
  return `p.id=? AND p.active_format='brew' AND p.role=? AND COALESCE(actor_role.version,0)=?
    AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))
    AND ${brewMember} AND ${participationSql('p.id')}
    AND ${parent}.workspace=p.active_format AND ${parent}.kind='private_group'
    AND EXISTS(SELECT 1 FROM settings membership WHERE membership.id=${privateGroupKey('p.id',parent+'.id')})`;
}
function actorArgs(viewer){
  return [viewer.id,viewer.role,roleProfile(viewer).version,Number(Boolean(viewer.is_owner))];
}
async function manageableTopic(db,viewer,id){
  const topic=await accessibleTopic(db,id,viewer);
  check(topic.kind==='group_topic','Выберите тему внутри личной группы.',400);
  const parent=await accessibleTopic(db,topic.parent_id,viewer);
  check(parent.kind==='private_group'&&parent.author===viewer.id,'Порядок и закрепление тем меняет создатель группы.',403);
  return topic;
}

export async function saveGroupTopic(db,viewer,input){
  check(viewer.active_format==='brew'&&viewer.staff_access&&canParticipate(viewer),'Для вашей должности создание тем в группе закрыто.',403);
  const parentId=str(input.parent_id,100),title=str(input.title,80),emoji=str(input.emoji,64);
  check(validTopicEmoji(emoji),'Выберите один эмодзи для темы.');
  const parent=await accessibleTopic(db,parentId,viewer);
  check(parent.kind==='private_group','Темы можно добавлять только в личную группу.',400);
  const id='gtopic:'+token(input.id),now=Date.now();
  const access=`EXISTS(SELECT 1 FROM topics parent JOIN members p ON p.id=?
    LEFT JOIN role_profiles actor_role ON actor_role.id=p.role
    WHERE parent.id=? AND ${currentActor(viewer)})`;
  const args=[viewer.id,parentId,...actorArgs(viewer)];
  // The actor, current membership and capacity are checked again by the write itself.
  // An identical retry remains valid even when another topic has since filled the group.
  const inserted=await db.prepare(`INSERT INTO topics(id,title,description,area,emoji,author,created_at,workspace,region,kind,parent_id)
    SELECT ?,?,'','all',?,?,?, 'brew','global','group_topic',?
    WHERE ${access} AND (EXISTS(SELECT 1 FROM topics WHERE id=?) OR
      (SELECT COUNT(*) FROM topics WHERE parent_id=? AND kind='group_topic')<100)
    ON CONFLICT(id) DO NOTHING`)
    .bind(id,title,emoji,viewer.id,now,parentId,...args,id,parentId).run();
  if(!changes(inserted)){
    check(await db.prepare('SELECT 1 FROM topics parent JOIN members p ON p.id=? LEFT JOIN role_profiles actor_role ON actor_role.id=p.role WHERE parent.id=? AND '+currentActor(viewer)).bind(...args).first(),
      'Группа или ваш доступ изменились. Обновите список тем.',403);
    const existing=await db.prepare("SELECT 1 FROM topics WHERE id=? AND kind='group_topic' AND parent_id=? AND title=? AND emoji=? AND author=?")
      .bind(id,parentId,title,emoji,viewer.id).first();
    check(existing,'Тема с таким номером уже создана. Обновите список тем.',409);
  }
  return {id,parent_id:parentId,kind:'group_topic'};
}

export async function setGroupTopicPin(db,viewer,input){
  const topic=await manageableTopic(db,viewer,input.id);
  check(typeof input.pinned==='boolean','Выберите действие с закреплением.');
  const access=`EXISTS(SELECT 1 FROM topics child JOIN topics parent ON parent.id=child.parent_id
    JOIN members p ON p.id=? LEFT JOIN role_profiles actor_role ON actor_role.id=p.role
    WHERE child.id=? AND child.kind='group_topic' AND parent.author=p.id AND ${currentActor(viewer)})`;
  const args=[viewer.id,topic.id,...actorArgs(viewer)];
  const result=await db.prepare(`UPDATE topics SET pinned=? WHERE id=? AND kind='group_topic' AND ${access}`)
    .bind(Number(input.pinned),topic.id,...args).run();
  if(!changes(result)){
    check(await db.prepare('SELECT 1 FROM topics child JOIN topics parent ON parent.id=child.parent_id JOIN members p ON p.id=? LEFT JOIN role_profiles actor_role ON actor_role.id=p.role WHERE child.id=? AND child.kind=\'group_topic\' AND parent.author=p.id AND '+currentActor(viewer)).bind(...args).first(),
      'Группа или ваш доступ изменились. Обновите список тем.',403);
    check(false,'Тема уже изменилась. Обновите список тем.',409);
  }
  return {id:topic.id,pinned:input.pinned};
}

export async function saveGroupTopicOrder(db,viewer,input){
  check(viewer.active_format==='brew'&&viewer.staff_access&&canParticipate(viewer),'Для вашей должности изменение порядка закрыто.',403);
  const parentId=str(input.parent_id,100),version=input.version,ids=input.ids;
  const parent=await accessibleTopic(db,parentId,viewer);
  check(parent.kind==='private_group'&&parent.author===viewer.id,'Порядок тем меняет создатель группы.',403);
  check(Number.isSafeInteger(version)&&version>=0,'Обновите список тем.');
  check(Array.isArray(ids)&&ids.length>0&&ids.length<=100&&ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=100)
    &&new Set(ids).size===ids.length,'Передайте полный список тем без повторов.');
  const kind=orderKind(parentId),order=JSON.stringify(ids);
  const access=`EXISTS(SELECT 1 FROM topics parent JOIN members p ON p.id=?
    LEFT JOIN role_profiles actor_role ON actor_role.id=p.role
    WHERE parent.id=q.parent AND parent.author=p.id AND ${currentActor(viewer)})`;
  const result=await db.prepare(`INSERT INTO chat_topic_orders(workspace,kind,region,ids,version)
    SELECT q.workspace,q.kind,'global',q.ids,q.previous+1
    FROM (SELECT 'brew' workspace,? kind,? ids,? previous,? parent) q
    LEFT JOIN chat_topic_orders o ON o.workspace=q.workspace AND o.kind=q.kind AND o.region='global'
    WHERE (COALESCE(o.version,0)=q.previous OR (o.version=q.previous+1 AND o.ids=q.ids))
      AND ${access}
      AND json_array_length(q.ids)=(SELECT COUNT(*) FROM topics t WHERE t.parent_id=q.parent AND t.kind='group_topic' AND t.workspace=q.workspace)
      AND NOT EXISTS(SELECT 1 FROM json_each(q.ids) item WHERE NOT EXISTS(
        SELECT 1 FROM topics t WHERE t.id=item.value AND t.parent_id=q.parent AND t.kind='group_topic' AND t.workspace=q.workspace))
    ON CONFLICT(workspace,kind,region) DO UPDATE SET ids=excluded.ids,version=excluded.version`)
    .bind(kind,order,version,parentId,viewer.id,...actorArgs(viewer)).run();
  check(changes(result),'Список тем изменился. Загрузите актуальный порядок.',409);
  return {version:version+1};
}

export function groupTopicOrdersStatement(db,viewer){
  return db.prepare(`SELECT o.kind,o.ids,o.version FROM chat_topic_orders o
    WHERE o.workspace='brew' AND o.region='global' AND EXISTS(
      SELECT 1 FROM topics parent JOIN members p ON p.id=?
      WHERE parent.id=substr(o.kind,7) AND o.kind='group:'||parent.id AND parent.kind='private_group'
        AND EXISTS(SELECT 1 FROM settings membership WHERE membership.id=${privateGroupKey('p.id','parent.id')}))`)
    .bind(viewer.id);
}
