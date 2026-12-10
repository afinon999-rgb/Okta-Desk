import {canParticipate} from '../roles.js';
import {avatarImageLimit} from '../collections.js';
import {customStickerId,stickerBody} from '../stickers.js';
import {multipart} from './chat-files.js';
import {inspectBytes,inspectObject,openInspectedObject,withFileBudget} from './inspected-files.js';
import {accessibleTopic} from './conversations.js';
import {roomMessageView} from './news-access.js';
import {check,changes,list,str} from './common.js';

const entryId=id=>'sticker:'+id;
const imageNames={'image/png':'sticker.png','image/jpeg':'sticker.jpg','image/webp':'sticker.webp','image/gif':'sticker.gif'};
const limit=avatarImageLimit;
function id(value){
  check(typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value),'Неизвестный стикер.');
  return value.toLowerCase();
}
function projection(row,message){
  return {id:row.storage_id||row.id,label:row.title,src:'/api/sticker?'+new URLSearchParams({id:row.storage_id||row.id,...(message&&{message:String(message)})})};
}
const read=(db,stickerId)=>db.prepare(`SELECT e.id entry_id,e.author,e.title,e.signature,e.status,e.workspace,u.id storage_id,u.object_key,u.mime,u.size,u.name
  FROM board_entries e JOIN board_uploads u ON u.entry_id=e.id AND u.position=0
  WHERE e.id=? AND e.kind='custom-sticker'`).bind(entryId(stickerId)).first();

export async function listCustomStickers(db,v){
  const rows=await list(db.prepare(`SELECT e.title,u.id storage_id FROM board_entries e JOIN board_uploads u ON u.entry_id=e.id AND u.position=0
    WHERE e.id>='sticker:' AND e.id<'sticker;' AND e.kind='custom-sticker' AND e.author=? AND e.status='ready' AND u.object_key IS NOT NULL
    ORDER BY e.created_at DESC,e.id DESC LIMIT 50`).bind(v.id));
  return {stickers:rows.map(row=>projection(row)),limit:50};
}

export async function saveCustomSticker(req,env,v){
  check(canParticipate(v),'Для вашей должности доступен только просмотр.',403);
  const declared=req.headers.get('Content-Length'),requestLimit=limit+65536;
  if(declared!==null)check(Number.isSafeInteger(Number(declared))&&Number(declared)>0&&Number(declared)<=requestLimit,'Стикер должен быть до 1 МБ.',413);
  return withFileBudget((declared===null?requestLimit:Number(declared))*3+1048576,async()=>{
    const form=await multipart(req,requestLimit);
    check([...form.keys()].every(key=>['id','label','file'].includes(key)),'Проверьте данные стикера.');
    const stickerId=id(form.get('id')),label=str(form.get('label'),40,false)||'Мой стикер',files=form.getAll('file');
    check(files.length===1&&typeof files[0]?.arrayBuffer==='function','Выберите одно изображение для стикера.');
    const file=files[0];check(Object.hasOwn(imageNames,file.type),'Выберите изображение PNG, JPEG, GIF или WebP.',415);
    check(file.size>0&&file.size<=limit,'Стикер должен быть до 1 МБ.',413);
    const bytes=await file.arrayBuffer(),digest=await inspectBytes(imageNames[file.type],file.type,bytes,undefined,'custom-sticker');
    const existing=await read(env.DB,stickerId);
    if(existing){
      check(existing.author===v.id&&existing.status==='ready'&&existing.title===label&&existing.signature===digest&&existing.object_key,
        'Стикер с этим номером уже сохранён с другим содержимым.',409);
      return projection(existing);
    }
    check(env.BUCKET,'Хранилище стикеров временно недоступно.',503);
    const key='files/'+stickerId+'/'+crypto.randomUUID(),entry=entryId(stickerId),db=env.DB;
    let keep=false;
    try{
      await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,Date.now()+3600000).run();
      const stored=await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:file.type}});
      check(stored?.size===bytes.byteLength&&stored.version&&stored.etag,'Не удалось сохранить стикер целиком.',503);
      await db.batch([
        db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
          SELECT ?,'custom-sticker','all','','',?,'',?,?,'ready',?,'brew'
          WHERE (SELECT COUNT(*) FROM board_entries WHERE author=? AND kind='custom-sticker' AND status='ready')<50
          ON CONFLICT(id) DO NOTHING`).bind(entry,label,v.id,Date.now(),digest,v.id),
        db.prepare(`INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key)
          SELECT ?,?,0,?,?,?,? WHERE EXISTS(SELECT 1 FROM board_entries WHERE id=? AND author=? AND title=? AND signature=? AND status='ready')
          ON CONFLICT(id) DO NOTHING`).bind(stickerId,entry,imageNames[file.type],file.type,bytes.byteLength,key,entry,v.id,label,digest),
        db.prepare(`DELETE FROM voice_object_cleanup WHERE object_key=? AND EXISTS
          (SELECT 1 FROM board_uploads WHERE entry_id=? AND object_key=?)`).bind(key,entry,key)
      ]);
      const saved=await read(db,stickerId);
      check(saved&&saved.author===v.id&&saved.status==='ready'&&saved.title===label&&saved.signature===digest&&saved.object_key,
        'Не удалось подтвердить сохранение стикера. Повторите запрос.',409);
      keep=saved.object_key===key;
      return projection(saved);
    }finally{
      if(!keep)try{
        await db.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after)
          SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM board_uploads WHERE object_key=?)`).bind(key,key).run();
        const {sweepVoiceObjects}=await import('./voice-cleanup.js');await sweepVoiceObjects(env);
      }catch{console.warn('Pending sticker cleanup');}
    }
  });
}

export async function removeCustomSticker(db,v,b){
  check(Object.keys(b).every(key=>key==='id'),'Передайте только стикер.');
  const stickerId=id(b.id),entry=entryId(stickerId);
  const result=await db.prepare(`UPDATE board_entries SET status='archived'
    WHERE id=? AND kind='custom-sticker' AND author=? AND status='ready'`).bind(entry,v.id).run();
  if(!changes(result))check(await db.prepare(`SELECT 1 FROM board_entries WHERE id=? AND kind='custom-sticker' AND author=? AND status='archived'`)
    .bind(entry,v.id).first(),'Стикер уже удалён или недоступен.',404);
  return {id:stickerId,removed:true};
}

export async function projectCustomStickers(db,rows){
  const ids=[...new Set(rows.map(row=>customStickerId(row.body)).filter(Boolean))];
  if(!ids.length)return rows;
  const stored=await list(db.prepare(`SELECT e.title,u.id storage_id,u.object_key FROM board_entries e JOIN board_uploads u ON u.entry_id=e.id AND u.position=0
    WHERE e.kind='custom-sticker' AND e.status IN ('ready','archived') AND e.id IN (${ids.map(()=>'?').join(',')})`).bind(...ids.map(entryId)));
  const byId=new Map(stored.filter(row=>row.object_key).map(row=>[row.storage_id,row]));
  return rows.map(row=>{
    const stickerId=customStickerId(row.body);if(!stickerId)return row;
    const found=byId.get(stickerId);
    return {...row,sticker:{id:'custom:'+stickerId,label:found?.title||'Стикер',src:found?projection(found,row.seq).src:''}};
  });
}

export async function serveCustomSticker(env,v,params,head=false){
  const stickerId=id(params.get('id')),row=await read(env.DB,stickerId);
  check(row&&['ready','archived'].includes(row.status)&&row.object_key,'Стикер недоступен.',404);
  if(row.author!==v.id){
    const seq=Number(params.get('message'));check(Number.isSafeInteger(seq)&&seq>0,'Стикер недоступен.',404);
    const message=await env.DB.prepare('SELECT topic_id,region,lead_broadcast FROM messages WHERE seq=? AND body=?').bind(seq,stickerBody('custom:'+stickerId)).first();
    check(message,'Стикер недоступен.',404);
    const topic=await accessibleTopic(env.DB,message.topic_id,v),view=roomMessageView(topic);
    check(view.id===message.topic_id&&(!view.filter||message.lead_broadcast===1)&&
      (topic.region!=='both'||['both',v.region].includes(message.region)),'Стикер недоступен.',404);
  }
  const snap=await inspectObject(env,{...row,id:row.storage_id,kind:'custom-sticker'});
  const headers={'Content-Type':row.mime,'Content-Length':String(row.size),'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"};
  if(head)return new Response(null,{headers});
  const object=await openInspectedObject(env.BUCKET,snap);check(object,'Стикер недоступен.',404);
  return new Response(object.body,{headers});
}
