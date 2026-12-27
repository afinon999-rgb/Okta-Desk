import {videoByteLimit,videoDurationLimit,videoNames} from '../video-notes.js';
import {chatFileLimit} from '../chat-files.js';
import {multipart} from './chat-files.js';
import {assertChatCanPost} from './chat-moderation.js';
import {accessibleTopic,chatMember} from './conversations.js';
import {check,token} from './common.js';
import {inspectBytes,withFileBudget} from './inspected-files.js';
import {saveChatMessage} from './mentions.js';
import {sweepVoiceObjects} from './voice-cleanup.js';

export async function sendVideoNote(req,env,viewer,id){
  const db=env.DB,topic=await accessibleTopic(db,id,viewer);
  check(topic.kind==='direct','Видеокружки доступны в личной переписке.',403);
  await assertChatCanPost(db,viewer.id,topic,viewer.region);
  const peer=topic.peer_a===viewer.id?topic.peer_b:topic.peer_a;
  check(await db.prepare('SELECT 1 FROM members p WHERE p.id=? AND '+chatMember).bind(peer).first(),'Переписка недоступна.',403);
  check(env.BUCKET,'Хранилище записей временно недоступно.',503);
  const maximum=videoByteLimit+64*1024,length=Number(req.headers.get('Content-Length')??maximum);
  check(Number.isSafeInteger(length)&&length>0&&length<=maximum,'Видеокружок превышает 24 МБ.',413);
  return withFileBudget(length*3+1024*1024,async()=>{
    const fields=await multipart(req,length);
    check([...fields.keys()].length===(3+Number(fields.has('reply_to'))+Number(fields.has('reply_part')))&&['token','duration_ms','file'].every(k=>fields.has(k)),'Проверьте данные видеокружка.');
    const tokenId=token(fields.get('token')),durationText=fields.get('duration_ms'),file=fields.get('file');
    check(typeof durationText==='string'&&/^\d{1,6}$/.test(durationText),'Не удалось прочитать длительность видеокружка.');
    const duration=Number(durationText);
    check(duration>0&&duration<=videoDurationLimit,'Выберите запись до двух минут.');
    check(typeof file?.arrayBuffer==='function'&&file.size>0&&file.size<=videoByteLimit,'Выберите запись до 24 МБ.',413);
    const mime=file.type.split(';')[0].toLowerCase();
    check(Object.hasOwn(videoNames,mime),'Выберите видео MP4, MOV или WebM.',415);
    const name=videoNames[mime],bytes=await file.arrayBuffer(),digest=await inspectBytes(name,mime,bytes,undefined,'direct-video');
    // Larger recordings use the existing upload table. Ordinary chat files keep their 15 MiB limit.
    const storageId=file.size>chatFileLimit?crypto.randomUUID():null;
    const key=storageId?'files/'+storageId+'/'+crypto.randomUUID():'chat/'+crypto.randomUUID();
    await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,Date.now()+3600000).run();
    try{
      const saved=await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:'application/octet-stream'}});
      check(saved?.size===file.size&&saved.version&&saved.etag,'Не удалось сохранить видеокружок.',503);
      const video={mime,duration_ms:duration,version:saved.version,etag:saved.etag};
      return await saveChatMessage(db,viewer,topic,tokenId,'Видеокружок',null,[],{key,name,size:file.size,digest,video,storageId},null,fields.has('reply_to')?Number(fields.get('reply_to')):null,null,fields.has('reply_part')?Number(fields.get('reply_part')):null);
    }finally{
      try{
        // Large recordings retain a cleanup entry: an older web release can delete their parent record.
        // The collector checks the upload ID and exact object key before deleting any bytes.
        await db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM chat_files WHERE object_key=?)').bind(key,key).run();
        await sweepVoiceObjects(env);
      }catch{console.warn('Video note cleanup deferred');}
    }
  });
}
