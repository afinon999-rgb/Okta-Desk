import {chatParts,photoLabel} from './chat-album.js';
import {chatFileType} from '../chat-files.js';
import {announcementRoom,newsDesk,isNewsDesk} from '../broadcast.js';
import {canDo,canDownloadWorkFiles} from '../roles.js';
import {check,list,token} from './common.js';
import {accessibleTopic,chatRoomAccess} from './conversations.js';
import {assertChatCanPost,mayPostSql} from './chat-moderation.js';
import {participationSql} from './role-profiles.js';
import {checkNewsWriter} from './news-access.js';
import {inspectObject,openInspectedObject} from './inspected-files.js';
import {saveChatMessage} from './mentions.js';
import {requireCustomSticker} from './sticker-access.js';
import {sweepVoiceObjects} from './voice-cleanup.js';

const group="t.kind IN ('topic','department','lead','private_group','group_topic')";
const readable=`${chatRoomAccess} AND ${group}`;
const sourceScope=` FROM messages m JOIN topics t ON t.id=m.topic_id JOIN members p ON p.id=?
  LEFT JOIN chat_files f ON f.message_seq=m.seq WHERE m.seq=? AND ${readable}`;
export const forwardJoin=" LEFT JOIN board_entries fw ON fw.id='chat-forward:'||m.token AND fw.kind='chat-forward' ";
// Check source membership again when committing. The destination uses the ordinary message write guards.
export const writeForwardGuard=`AND ${group} AND EXISTS(SELECT 1 ${sourceScope} AND t.id<>?)`;

async function readSource(db,v,seq){
  check(Number.isSafeInteger(seq)&&seq>0,'Выберите сообщение для пересылки.');
  const source=await db.prepare('SELECT m.body,m.material_id,t.id AS topic_id,f.name,f.size,f.digest,f.object_key'+sourceScope).bind(v.id,seq).first();
  check(source,'Исходное сообщение недоступно.',404);
  return source;
}

export async function forwardTargets(db,v,seq){
  const source=await readSource(db,v,seq);
  // chatRoomAccess below permits a group_topic only with membership in its
  // private_group in the same workspace, including for its original creator.
  return list(db.prepare(`SELECT t.id,t.title,t.kind,t.emoji,t.area,t.official,city.value region,t.kind IN ('topic','department') regional,
    CASE WHEN t.kind='group_topic' THEN (SELECT parent.title FROM topics parent
      WHERE parent.id=t.parent_id AND parent.workspace=t.workspace AND parent.kind='private_group') END parent_title
    FROM topics t JOIN members p ON p.id=? CROSS JOIN json_each('["kmv","domodedovo"]') city
    WHERE ${readable} AND t.id NOT IN (?,?) AND (t.id<>? OR ?<>?) AND ${participationSql('p.id')}
    AND (t.id<>? AND COALESCE(t.official,0)=0 OR ?=1)
    AND CASE WHEN t.kind IN ('topic','department') THEN t.region IN ('both',city.value) ELSE city.value=? END
    AND ${mayPostSql('p.id','city.value')} ORDER BY t.title COLLATE NOCASE,t.id,city.value`)
    .bind(v.id,source.topic_id,announcementRoom,newsDesk,source.topic_id,announcementRoom,newsDesk,Number(canDo(v,'news.publish')),v.region));
}

export function recordForward(db,tokenId,seq,part='',label=''){
  return db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    SELECT 'chat-forward:'||m.token,'chat-forward',?,m.topic_id,'',?,CAST(? AS TEXT),m.author,m.created_at,'ready','',t.workspace
    FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.token=? AND changes()=1`).bind(String(part),label,seq,tokenId);
}

export async function forwardMessage(env,v,b){
  const db=env.DB,tokenId=token(b.token),seq=b.source,part=b.part??null;
  if(part!==null)check(canDownloadWorkFiles(v)&&Number.isSafeInteger(part)&&part>=0&&part<10,'Проверьте выбранное фото.');
  check(Number.isSafeInteger(seq)&&seq>0,'Выберите сообщение для пересылки.');
  const topic=await accessibleTopic(db,b.topic_id,v);
  check(['topic','lead','private_group','group_topic'].includes(topic.kind),'Выберите группу для пересылки.');
  checkNewsWriter(topic,v);
  const publishing=isNewsDesk(topic),storageId=publishing?announcementRoom:topic.id;
  const previous=await db.prepare('SELECT m.seq,m.topic_id,m.author,m.region,m.lead_broadcast,fw.area AS part,CAST(fw.body AS INTEGER) source FROM messages m'+forwardJoin+' WHERE m.token=?').bind(tokenId).first();
  if(previous){
    check(previous.source===seq&&previous.part===String(part??'')&&previous.author===v.id&&previous.topic_id===storageId&&Boolean(previous.lead_broadcast)===publishing
      &&(topic.kind!=='topic'||topic.region!=='both'||['both',v.region].includes(previous.region)),
      'Это сообщение уже отправлено с другим содержимым.',409);
    return {id:topic.id,seq:previous.seq};
  }
  await assertChatCanPost(db,v.id,topic,v.region);
  const source=await readSource(db,v,seq);
  check(source.topic_id!==storageId,'Выберите другую группу.');
  await requireCustomSticker(db,v,source.body,true);
  if(part!==null)check(source.object_key,'Выберите сообщение с фотографией.');
  const material=part===null&&v.active_format==='brew'&&topic.workspace==='brew'?source.material_id:null;
  check(source.body||source.object_key||material,'Перешлите текст или файл. Техкарта доступна в своём формате.',400);
  const save=file=>saveChatMessage(db,v,topic,tokenId,part===null?source.body:'',material,[],file,null,null,seq,part);
  if(!source.object_key)return save(null);

  check(env.BUCKET,'Хранилище файлов временно недоступно.',503);
  const album=await chatParts(db,seq);
  if(part!==null)photoLabel(album,part);
  album[0].mime=chatFileType(source.name);
  const files=part===null?album:[album[part]];
  const copied=[];
  try{
    for(const file of files){
      const verified=await inspectObject(env,{...file,workspace:topic.workspace,kind:'chat'}),key='chat/'+crypto.randomUUID();
      await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,Date.now()+3600000).run();
      copied.push({key,name:file.name,size:file.size,digest:file.digest,mime:file.mime});
      const original=await openInspectedObject(env.BUCKET,verified);
      const copy=await env.BUCKET.put(key,original.body,{httpMetadata:{contentType:'application/octet-stream'}});
      check(copy?.size===file.size,'Не удалось переслать файл целиком.',503);
    }
    return await save({...copied[0],...copied.length>1&&{album:copied}});
  }finally{
    try{
      for(const file of copied)await db.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after)
        SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM chat_files WHERE object_key=?) AND NOT EXISTS(SELECT 1 FROM board_uploads WHERE object_key=?)`).bind(file.key,file.key,file.key).run();
      await sweepVoiceObjects(env);
    }catch{console.warn('Forwarded file cleanup deferred');}
  }
}
