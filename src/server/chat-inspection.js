import {check,list,str} from './common.js';
import {accessibleTopic,chatRoomAccess,roomName} from './conversations.js';
import {cityMessage,roomMessageView} from './news-access.js';
import {commonChatId} from '../topics.js';
import {announcementRoom,newsDesk} from '../broadcast.js';
import {normalizeChatSearch,chatSearchFragment} from '../chat-search.js';

// A saved link can name the old city. Resolve only currently visible
// single-city public topics and, when supplied, the exact message in that topic.
export async function topicLinkTarget(db,viewer,params){
  const seq=params.has('seq')?Number(params.get('seq')):null;
  check(seq===null||Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
  const result=await db.prepare(`SELECT t.id AS topic_id,t.region FROM topics t JOIN members p ON p.id=?
    WHERE t.id=? AND t.kind='topic' AND t.department_access IS NULL AND t.region IN ('kmv','domodedovo')
      AND ${chatRoomAccess} AND (? IS NULL OR EXISTS(SELECT 1 FROM messages m WHERE m.topic_id=t.id AND m.seq=?))`)
    .bind(viewer.id,str(params.get('topic'),100),seq,seq).first();
  check(result,'Переписка недоступна.',404);
  return result;
}

export async function searchChat(db,viewer,params){
  const query=normalizeChatSearch(str(params.get('q'),100));check(query.length>=2,'Введите хотя бы два символа.');
  const view=params.get('view')||'topic';check(['topic','lead','direct'].includes(view),'Выберите вкладку чатов.');
  const before=Number(params.get('before')||Number.MAX_SAFE_INTEGER);check(Number.isSafeInteger(before)&&before>0,'Неверная страница поиска.');
  const selected=params.get('topic');if(selected)await accessibleTopic(db,selected,viewer);
  const kinds={topic:"t.kind IN ('topic','department')",lead:"t.kind='lead'",direct:"t.kind IN ('direct','private_group','group_topic')"}[view];
  const scope=`FROM topics t JOIN members p ON p.id=? WHERE ${chatRoomAccess} AND ${kinds}
    AND (t.kind NOT IN ('topic','department') OR t.region IN ('both',?))${selected?' AND t.id=?':''}`;
  const args=[viewer.id,viewer.region,...selected?[selected]:[]];
  const topics=before===Number.MAX_SAFE_INTEGER?await list(db.prepare(`SELECT t.id AS topic_id,${roomName} AS title,t.kind,t.description ${scope} AND t.id<>'${commonChatId}' ORDER BY t.id`).bind(...args)):[];
  const matches=topics.filter(row=>normalizeChatSearch(row.title+' '+row.description).includes(query)).map(({description,...row})=>row);
  const rows=await list(db.prepare(`SELECT m.seq,m.body,m.created_at,a.name AS author,t.id AS topic_id,${roomName} AS title,t.kind,
    (SELECT name FROM chat_files WHERE message_seq=m.seq) AS file_name
    FROM topics t JOIN members p ON p.id=? JOIN messages m ON m.topic_id=CASE WHEN t.id='${newsDesk}' THEN '${announcementRoom}' ELSE t.id END
    JOIN members a ON a.id=m.author WHERE ${chatRoomAccess} AND ${kinds}
    AND (t.kind NOT IN ('topic','department') OR t.region IN ('both',?)) AND ${cityMessage('t.region')}
    AND t.id<>'${commonChatId}' AND (t.id<>'${newsDesk}' OR m.lead_broadcast=1)${selected?' AND t.id=?':''} AND m.seq<? ORDER BY m.seq DESC LIMIT 201`)
    .bind(viewer.id,viewer.region,viewer.region,...selected?[selected]:[],before));
  const items=[];let scanned=0;
  for(const row of rows.slice(0,200)){
    scanned++;if(normalizeChatSearch(row.body+' '+(row.file_name||'')).includes(query)){
      const {body,...item}=row;items.push({...item,fragment:chatSearchFragment(body||row.file_name,query)});
      if(items.length===20)break;
    }
  }
  return {topics:matches,items,next:scanned&&((scanned<Math.min(rows.length,200))||rows.length>200)?rows[scanned-1].seq:null};
}

export async function messageInfo(db,viewer,params){
  const topic=await accessibleTopic(db,str(params.get('topic'),100),viewer),view=roomMessageView(topic),seq=Number(params.get('seq'));
  check(Number.isSafeInteger(seq)&&seq>0,'Выберите сообщение.');
  const access=chatRoomAccess.replace(/\bt\./g,'access_t.').replace(/\bp\./g,'access_p.');
  const stillAllowed=`EXISTS(SELECT 1 FROM topics access_t JOIN members access_p ON access_p.id=? WHERE access_t.id=? AND ${access})`;
  const archive=params.get('history')==='shared';
  if(archive)check(topic.kind==='topic'&&topic.region==='both'&&topic.id!==announcementRoom,'Общий архив недоступен.',404);
  const message=await db.prepare('SELECT m.seq,m.region,m.lead_broadcast FROM messages m WHERE m.topic_id=? AND m.seq=? AND '+(archive?"m.region='both'":cityMessage())+view.filter+' AND '+stillAllowed)
    .bind(view.id,seq,...archive?[]:[topic.region,viewer.region],viewer.id,topic.id).first();check(message,'Сообщение недоступно.',404);
  const reactions=await list(db.prepare(`SELECT p.id,p.name,e.body AS emoji FROM board_entries e JOIN members p ON p.id=e.author
    JOIN topics t ON t.id=? WHERE e.kind='chat-reaction' AND e.workspace=t.workspace AND e.branch=? AND ${chatRoomAccess} AND ${stillAllowed} ORDER BY e.body,p.name,p.id`)
    .bind(topic.id,String(seq),viewer.id,topic.id));
  const region=['topic','department'].includes(topic.kind)?topic.region==='both'?message.region:topic.region:'global';
  const readers=await list(db.prepare(`SELECT p.id,p.name,MAX(r.through_seq) AS through_seq FROM topics t JOIN members p ON ${chatRoomAccess}
    JOIN regional_reads r ON r.topic_id=? AND r.member_id=p.id WHERE t.id=? AND r.through_seq>=?
    AND (r.region=? OR (?=1 AND r.region='global') OR (?='both' AND ?='${announcementRoom}' AND r.region IN ('kmv','domodedovo')))
    AND ${stillAllowed} GROUP BY p.id,p.name ORDER BY p.name,p.id`).bind(view.id,topic.id,seq,region,message.lead_broadcast,message.region,view.id,viewer.id,topic.id));
  return {seq,reactions,readers,region};
}
