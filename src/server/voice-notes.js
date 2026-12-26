import {voiceByteLimit,voiceDurationLimit} from '../voice-notes.js';
import {multipart} from './chat-files.js';
import {activeMuteStatement} from './chat-moderation.js';
import {accessibleTopic,chatMember,chatRoomAccess} from './conversations.js';
import {check,token} from './common.js';
import {checkedDigest,openInspectedObject,withFileBudget} from './inspected-files.js';
import {rangeFor} from './media.js';
import {saveChatMessage} from './mentions.js';
import {blockedFileSignature} from './security-alerts.js';
import {matchesThreatHash} from './threat-hashes.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {inspectVoiceFormat} from './voice-format.js';

const maxBody=voiceByteLimit+64*1024;
export async function sendVoiceNote(req,env,v,id){
  const db=env.DB,topic=await accessibleTopic(db,id,v);
  check(topic.kind==='direct','Голосовые сообщения доступны в личной переписке.',403);
  const peer=topic.peer_a===v.id?topic.peer_b:topic.peer_a;
  check(await db.prepare('SELECT 1 FROM members p WHERE p.id=? AND '+chatMember).bind(peer).first(),'Собеседнику больше недоступен чат.',403);
  check(!await activeMuteStatement(db,v.id,topic,v.region).first(),'Отправка сообщений ограничена.',403);
  check(env.BUCKET,'Хранилище записей временно недоступно.',503);
  const length=Number(req.headers.get('Content-Length')??maxBody);
  check(Number.isSafeInteger(length)&&length>0&&length<=maxBody,'Запись превышает 4 МБ.',413);
  return withFileBudget(length*3+1024*1024,async()=>{
    const form=await multipart(req,length);
    check([...form.keys()].length===(3+Number(form.has('reply_to'))+Number(form.has('reply_part')))&&['file','duration_ms','token'].every(key=>form.has(key)),'Проверьте данные записи.');
    const tokenId=token(form.get('token')),file=form.get('file'),rawDuration=form.get('duration_ms');
    check(typeof rawDuration==='string'&&/^\d{1,6}$/.test(rawDuration),'Проверьте длительность записи.');
    const duration=Number(rawDuration);
    check(duration>=1&&duration<=voiceDurationLimit,'Максимальная длительность записи — две минуты.');
    check(typeof file?.arrayBuffer==='function'&&file.size>0,'Пустая голосовая запись.');
    check(file.size<=voiceByteLimit,'Запись превышает 4 МБ.',413);
    const bytes=await file.arrayBuffer(),digest=await checkedDigest(bytes);
    const mime=inspectVoiceFormat(new Uint8Array(bytes),file.type);
    const key='chat/'+crypto.randomUUID();
    await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,Date.now()+3600000).run();
    try{
      const object=await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:'application/octet-stream'}});
      check(object?.size===file.size&&object.version&&object.etag,'Не удалось сохранить запись.',503);
      return await saveChatMessage(db,v,topic,tokenId,'Голосовое сообщение',null,[],null,
        {key,version:object.version,etag:object.etag,mime,size:file.size,duration_ms:duration,digest},form.has('reply_to')?Number(form.get('reply_to')):null,null,form.has('reply_part')?Number(form.get('reply_part')):null);
    }finally{
      // A committed recording has already released this reservation. Duplicates and
      // interrupted writes can be removed safely even if their final lookup failed.
      try{
        // An exceptionally slow PUT can complete after its original lease was collected.
        await db.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after)
          SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM direct_voice_notes WHERE object_key=?)`).bind(key,key).run();
        await sweepVoiceObjects(env);
      }catch{console.warn('Voice object cleanup deferred');}
    }
  });
}
export async function playVoiceNote(req,env,v,raw,video=false){
  const seq=Number(raw);
  check(Number.isSafeInteger(seq)&&seq>0,'Неизвестная запись.');
  const source=video?`SELECT COALESCE(n.object_key,u.object_key) object_key,COALESCE(n.size,u.size) size,COALESCE(n.digest,clip.signature) digest,json_extract(clip.body,'$.mime') mime,
    json_extract(clip.body,'$.version') object_version,json_extract(clip.body,'$.etag') etag
    FROM messages m JOIN board_entries clip ON clip.id='direct-video:'||m.token AND clip.kind='direct-video' AND clip.workspace='brew'
    LEFT JOIN chat_files n ON n.message_seq=m.seq LEFT JOIN board_uploads u ON u.entry_id=clip.id AND u.position=0`:
    'SELECT n.* FROM direct_voice_notes n JOIN messages m ON m.seq=n.message_seq';
  const note=await env.DB.prepare(source+`
    JOIN topics t ON t.id=m.topic_id JOIN members p ON p.id=?
    WHERE m.seq=? AND t.kind='direct' AND ${chatRoomAccess}`).bind(v.id,seq).first();
  check(note?.object_key,'Запись недоступна.',404);
  check(env.BUCKET,'Хранилище записей временно недоступно.',503);
  if(matchesThreatHash(note.digest,note.size))throw blockedFileSignature('Запись не прошла проверку безопасности.');
  const rawRange=req.headers.get('Range'),range=rawRange?rangeFor(rawRange,note.size):null;
  const headers={'Content-Type':note.mime,'Accept-Ranges':'bytes','Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Content-Disposition':'inline'};
  if(rawRange&&!range)return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+note.size}});
  headers['Content-Length']=String(range?.length??note.size);
  if(range)headers['Content-Range']='bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+note.size;
  const response={status:range?206:200,headers};
  const stamp={key:note.object_key,size:note.size,version:note.object_version,etag:note.etag};
  if(req.method==='HEAD'){
    const object=await env.BUCKET.head(stamp.key);
    check(object?.version===stamp.version&&object.etag===stamp.etag&&object.size===stamp.size,'Запись недоступна.',404);
    return new Response(null,response);
  }
  const object=await openInspectedObject(env.BUCKET,stamp,range);
  return new Response(object.body,response);
}
