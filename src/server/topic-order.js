import {changes,check} from './common.js';
import {commonChatRoom} from './conversations.js';

export function topicOrdersStatement(db,workspace,region,includeLeadership=false){
  return db.prepare(`SELECT kind,ids,version FROM chat_topic_orders WHERE workspace=?
    AND ((kind='topic' AND region=?) OR (kind='lead' AND region='global' AND ?=1))`)
    .bind(workspace,region,Number(includeLeadership));
}

// Keep live message previews and receipts while sorting solely by the owner's list.
// New topics retain their creation order at the end until the next arrangement.
export function orderedTopics(available,order){
  if(!order)return available;
  const remaining=new Map(available.map(topic=>[topic.id,topic]));
  const result=[];
  for(const id of JSON.parse(order.ids)){
    if(remaining.has(id)){result.push(remaining.get(id));remaining.delete(id);}
  }
  return result.concat(Array.from(remaining.values()));
}

export async function saveTopicOrder(db,viewer,{kind,ids,version}){
  check(viewer.is_owner,'Порядок тем может менять только владелец.',403);
  check(kind==='topic'||kind==='lead','Выберите список общих тем или тем руководства.');
  check(Number.isSafeInteger(version)&&version>=0,'Обновите список тем.');
  check(Array.isArray(ids)&&ids.length>0&&ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=100)
    &&new Set(ids).size===ids.length,'Передайте полный список тем без повторов.');
  const region=kind==='lead'?'global':viewer.region;
  const order=JSON.stringify(ids);
  const visible=`(t.workspace=q.workspace OR q.workspace='brew' AND ${commonChatRoom})
    AND (t.kind=q.kind OR (t.kind='department' AND q.kind='topic')) AND (q.kind='lead' OR t.region IN ('both',q.region))`;
  // Compare both the saved revision and the current set in the same write. A
  // concurrent new/moved topic or second owner device cannot be silently lost.
  const result=await db.prepare(`INSERT INTO chat_topic_orders(workspace,kind,region,ids,version)
    SELECT q.workspace,q.kind,q.region,q.ids,q.previous+1
    FROM (SELECT ? workspace,? kind,? region,? ids,? previous) q
    LEFT JOIN chat_topic_orders o ON o.workspace=q.workspace AND o.kind=q.kind AND o.region=q.region
    WHERE (COALESCE(o.version,0)=q.previous OR (o.version=q.previous+1 AND o.ids=q.ids))
    AND EXISTS(SELECT 1 FROM members p JOIN staff_registration s ON s.member_id=p.id
      JOIN settings marker ON marker.id='owner/'||p.id WHERE p.id=? AND p.active_format=q.workspace AND s.approval_status='approved')
    AND json_array_length(q.ids)=(SELECT COUNT(*) FROM topics t WHERE ${visible})
    AND NOT EXISTS(SELECT 1 FROM json_each(q.ids) item WHERE NOT EXISTS(SELECT 1 FROM topics t WHERE t.id=item.value AND ${visible}))
    ON CONFLICT(workspace,kind,region) DO UPDATE SET ids=excluded.ids,version=excluded.version`)
    .bind(viewer.active_format,kind,region,order,version,viewer.id).run();
  check(changes(result),'Список тем изменился. Загрузите актуальный порядок.',409);
  return {version:version+1};
}
