import {check,json} from './common.js';
import {accessibleTopic} from './conversations.js';
import {inspectBytes,withFileBudget} from './inspected-files.js';
import {chatFileLimit} from '../chat-files.js';

const pending=new Map();
const lifetime=55000;
let servingBytes=0;
export function storeDeviceManifest(db,token,file){
  return db.prepare(`INSERT OR IGNORE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    SELECT 'device-file:'||m.token,'device-file','',t.id,'',?,?,m.author,m.created_at,'ready','',t.workspace
    FROM messages m JOIN topics t ON m.topic_id=t.id AND t.kind='direct' WHERE m.token=? AND changes()=1`)
    .bind(file.name,JSON.stringify({size:file.size,mime:file.mime,digest:file.digest}),token);
}
function finish(session,message){
  if(pending.get(session.id)!==session)return;
  pending.delete(session.id);clearTimeout(session.timer);
  if(message)session.reject?.(new Error(message));
}
export function deliveryRequests(db,user){
  return [...pending.values()].filter(s=>s.db===db&&s.sender===user&&s.resolve&&!s.receiving&&s.until>Date.now())
    .map(({id,token,digest})=>({id,token,digest}));
}
async function fileRecord(db,v,seq){
  check(Number.isSafeInteger(seq)&&seq>0,'Выберите вложение.');
  const row=await db.prepare(`SELECT m.token,m.topic_id topic,m.author sender,e.title name,e.body FROM messages m JOIN board_entries e
    ON e.id='device-file:'||m.token AND e.kind='device-file' AND e.workspace=? WHERE m.seq=?`).bind(v.active_format,seq).first();
  check(row,'Файл больше недоступен.',404);
  const topic=await accessibleTopic(db,row.topic,v);
  check(topic.kind==='direct'&&(v.id===topic.peer_a||v.id===topic.peer_b),'Файл доступен участникам переписки.',403);
  return {...row,...JSON.parse(row.body)};
}
async function boundedBody(req,maximum){
  const reader=req.body?.getReader();check(reader,'Выберите файл.');
  const bytes=new Uint8Array(maximum);let size=0;
  try{for(;;){const chunk=await reader.read();if(chunk.done)break;
    if(size+chunk.value.length>maximum){await reader.cancel();check(false,'Размер файла изменился.',413);}
    bytes.set(chunk.value,size);size+=chunk.value.length;
  }}finally{reader.releaseLock();}
  check(size===maximum,'Файл не получен целиком.',409);return bytes;
}
function responseStream(bytes){
  servingBytes+=bytes.byteLength;
  let offset=0,active=true;
  function end(){if(active){active=false;servingBytes-=bytes.byteLength;bytes=null;}}
  return new ReadableStream({
    pull(controller){
      if(offset<bytes.byteLength){const chunk=bytes.subarray(offset,offset+65536);offset+=chunk.length;controller.enqueue(chunk);}
      if(offset>=bytes.byteLength){controller.close();end();}
    },cancel:end
  });
}
export async function deviceTransfer(req,db,v,url){
  const action=url.pathname.split('/').at(-1);
  check(v.staff_access&&v.active_format==='brew','Нужен доступ сотрудника.',403);
  if(action==='request'){
    check(req.method==='POST','Нужен POST.',405);
    const seq=Number(url.searchParams.get('seq')),file=await fileRecord(db,v,seq);
    check(file.sender!==v.id,'Исходный файл хранится на устройстве отправителя.');
    for(const prior of pending.values())if(prior.db===db&&prior.receiver===v.id&&prior.seq===seq)finish(prior,'Начато новое получение.');
    check(pending.size<32&&[...pending.values()].filter(s=>s.receiver===v.id).length<3,'Идёт другая передача. Повторите позже.',429);
    const id=crypto.randomUUID(),session={...file,db,id,seq,receiver:v.id,until:Date.now()+lifetime};
    session.timer=setTimeout(()=>finish(session,'Устройство отправителя не ответило. Откройте файл позже.'),lifetime);
    session.timer.unref?.();pending.set(id,session);return json({id});
  }
  const session=pending.get(url.searchParams.get('id'));
  check(session?.db===db&&session.until>Date.now(),'Передача завершилась. Откройте файл ещё раз.',404);
  check(v.id===(action==='receive'?session.receiver:session.sender),'Нет доступа к передаче.',403);
  const file=await fileRecord(db,v,session.seq);
  check(file.token===session.token&&file.digest===session.digest,'Запись о файле изменилась.',409);
  if(action==='receive'){
    check(req.method==='GET'&&!session.resolve,'Получение уже началось.',409);
    const abort=()=>finish(session,'Получение прервано.');
    req.signal?.addEventListener('abort',abort,{once:true});
    try{
      const bytes=await new Promise((resolve,reject)=>{session.resolve=resolve;session.reject=reject;if(req.signal?.aborted)abort();});
      return new Response(responseStream(bytes),{headers:{'Content-Type':'application/octet-stream','Content-Length':String(file.size),
        'Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'}});
    }catch(e){check(false,e.message,408);}
    finally{req.signal?.removeEventListener('abort',abort);finish(session);}
  }
  check(action==='provide'&&req.method==='POST','Метод недоступен.',405);
  check(session.resolve&&!session.receiving,'Получатель ещё не готов.',409);
  check(file.size<=chatFileLimit&&servingBytes+file.size<=48*1024*1024,'Идёт другая передача. Повторите позже.',503);
  session.receiving=true;
  try{
    return await withFileBudget(file.size*3+1024*1024,async()=>{
      const bytes=await boundedBody(req,file.size);
      const received=await inspectBytes(file.name,file.mime,bytes.buffer);
      check(received===file.digest,'Содержимое переданного файла изменилось.',409);
      check(pending.get(session.id)===session&&session.until>Date.now(),'Получатель отключился.',409);
      check(servingBytes+file.size<=48*1024*1024,'Идёт другая передача.',503);
      session.resolve(bytes);return json({sent:true});
    });
  }catch(e){finish(session,'Передача прервалась. Откройте файл ещё раз.');throw e;}
}
