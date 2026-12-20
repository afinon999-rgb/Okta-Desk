import {validateStreamVideo} from './stream-video-safety.js';
import {segmentedBucket,mediaEnvironment} from './segmented-bucket.js';
import {reportImageLimit,reportVideoLimit,recordingNames,screenshotNames} from '../support.js';
import {allowedFile,avatarImageLimit,collectionFileLimit} from '../collections.js';
import {chatFileLimit} from '../chat-files.js';
import {blockedFileSignature} from './security-alerts.js';
import {ApiError,check} from './common.js';
import {THREAT_INDEX_REVISION,matchesThreatHash} from './threat-hashes.js';
import {validateFileDeclaration,validateStoredFile} from './file-safety.js';

// Bump whenever validation changes. Old attestations must never skip a newer inspection.
const policy='structural-5/'+THREAT_INDEX_REVISION;
const mib=1024*1024,scanBudget=85*mib;
let reserved=0;
const hex=bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
export async function withFileBudget(estimate,operation){
  // Only the count is global. Each request retains its own I/O context, timers and buffers.
  const until=Date.now()+4000;
  // An individual training video can exceed the normal pool. Inspect it exclusively.
  while(reserved+estimate>Math.max(scanBudget,estimate)){
    check(Date.now()<until,'Идёт проверка другого файла. Повторите через несколько секунд.',503);
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  reserved+=estimate;
  try{return await operation();}finally{reserved-=estimate;}
}
export async function checkedDigest(bytes,digest){
  const hash=digest??hex(await crypto.subtle.digest('SHA-256',bytes));
  if(matchesThreatHash(hash,bytes.byteLength))throw blockedFileSignature(blocked);
  return hash;
}
export async function inspectBytes(name,mime,bytes,digest,kind){
  const hash=await checkedDigest(bytes,digest);
  validateStoredFile(name,mime,bytes,kind);
  return hash;
}
const blocked='Вложение не прошло проверку безопасности.';

function descriptor(f){
  const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
  const matchesKey=f.kind==='chat'?new RegExp('^chat/'+uuid+'$').test(f.object_key):
    new RegExp('^files/'+uuid+'/'+uuid+'$').test(f.object_key)&&f.object_key.split('/')[1]===f.id;
  check(matchesKey,blocked,415);
  const mime=validateFileDeclaration(f.name,f.mime);
  const privateImage=['image/png','image/jpeg','image/webp'].includes(mime)||f.kind==='custom-sticker'&&mime==='image/gif';
  const reportMedia=f.kind==='support-attachments'&&(Object.hasOwn(screenshotNames,mime)||Object.hasOwn(recordingNames,mime));
  check(f.kind==='chat'||reportMedia||['support','avatar','custom-sticker'].includes(f.kind)&&privateImage||allowedFile(f.kind,mime)&&['invoices','training','guide-media','writeoff'].includes(f.kind),blocked,415);
  const limit=reportMedia?(Object.hasOwn(recordingNames,mime)?reportVideoLimit:reportImageLimit):f.kind==='support'?4*mib:['avatar','custom-sticker'].includes(f.kind)?avatarImageLimit:f.kind==='chat'?chatFileLimit:collectionFileLimit(f.kind,mime);
  check(Number.isSafeInteger(f.size)&&f.size>0&&f.size<=limit,blocked,415);
  check(typeof f.workspace==='string'&&f.workspace.length,blocked,415);
  return {...f,mime};
}
async function snapshot(bucket,f){
  const head=await bucket.head(f.object_key);
  check(head,'Файл недоступен.',404);
  check(head.size===f.size,blocked,415);
  check(typeof head.version==='string'&&head.version&&typeof head.etag==='string'&&head.etag,'Не удалось подтвердить версию файла.',503);
  return {key:f.object_key,etag:head.etag,version:head.version,size:head.size};
}
export async function openInspectedObject(bucket,s,range){
  const obj=await bucket.get(s.key,{onlyIf:{etagMatches:s.etag},...range&&{range}});
  if(!obj?.body||obj.version!==s.version||obj.etag!==s.etag||obj.size!==s.size){
    await obj?.body?.cancel();
    throw new ApiError(409,'Версия файла изменилась. Обновите страницу.');
  }
  return obj;
}
function savedVerdict(row,f,s){
  if(!row||row.policy!==policy||row.object_version!==s.version||row.etag!==s.etag||row.workspace!==f.workspace||
     row.kind!==f.kind||row.name!==f.name||row.mime!==f.mime||row.size!==f.size||row.expected_digest!==(f.digest||''))return false;
  check(row.verdict==='passed',blocked,415);
  return true;
}
const readStamp=(db,key)=>db.prepare('SELECT * FROM file_inspections WHERE object_key=?').bind(key).first();
async function scan(db,bucket,f,s){
  // A second request may have completed the same inspection while this request waited.
  if(savedVerdict(await readStamp(db,s.key),f,s))return;
  if(f.mime.startsWith('video/')&&f.kind!=='chat'){
    const native=globalThis.process?.getBuiltinModule?.('node:crypto')?.createHash('sha256');
    const hashing=native?null:typeof crypto.DigestStream==='function'?new crypto.DigestStream('SHA-256'):null,writer=hashing?.getWriter();
    check(native||writer,'Потоковая проверка временно недоступна.',503);let received=0;
    async function read(offset,length){
      const page=await openInspectedObject(bucket,s,{offset,length});const bytes=new Uint8Array(await page.arrayBuffer());check(bytes.length===length,blocked,415);return bytes;
    }
    async function consume(bytes){if(native)native.update(bytes);else await writer.write(bytes);received+=bytes.length;}
    async function page(offset,length){
      while(received<offset)await consume(await read(received,Math.min(8*mib,offset-received)));
      const bytes=await read(offset,length);if(offset===received)await consume(bytes);return bytes;
    }
    try{
      await validateStreamVideo(s.size,f.mime,page);
      while(received<s.size)await consume(await read(received,Math.min(8*mib,s.size-received)));
      if(writer)await writer.close();
    }catch(error){if(writer)await writer.abort().catch(()=>{});throw error;}finally{writer?.releaseLock();}
    check(received===s.size,blocked,415);const digest=native?native.digest('hex'):hex(await hashing.digest);
    if(matchesThreatHash(digest,s.size))throw blockedFileSignature(blocked);if(f.digest)check(f.digest===digest,blocked,415);
    await db.prepare('INSERT OR REPLACE INTO file_inspections(object_key,object_version,etag,policy,workspace,kind,name,mime,size,expected_digest,verdict) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .bind(s.key,s.version,s.etag,policy,f.workspace,f.kind,f.name,f.mime,f.size,f.digest||'','passed').run();
    return digest;
  }
  const obj=await openInspectedObject(bucket,s);
  const bytes=new Uint8Array(s.size), reader=obj.body.getReader();
  const hashing=typeof crypto.DigestStream==='function'?new crypto.DigestStream('SHA-256'):null;
  const writer=hashing?.getWriter();
  // Node 24 serves the VPS and preview. Hash chunks there too, so WebCrypto
  // does not need a second file-sized buffer for a large training video.
  const nodeHash=hashing?null:globalThis.process?.getBuiltinModule?.('node:crypto')?.createHash('sha256');
  let offset=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      check(offset+value.byteLength<=s.size,blocked,415);bytes.set(value,offset);offset+=value.byteLength;
      if(writer)await writer.write(value);
      else nodeHash?.update(value);
    }
    if(writer)await writer.close();
  }catch(error){if(writer)await writer.abort().catch(()=>{});throw error;}
  finally{await reader.cancel();reader.releaseLock();writer?.releaseLock();}
  check(offset===s.size,blocked,415);
  let verdict='passed',rejection;
  try{
    const streamedDigest=hashing?hex(await hashing.digest):nodeHash?.digest('hex');
    const digest=await inspectBytes(f.name,f.mime,bytes,streamedDigest,f.kind);
    if(f.digest)check(f.digest===digest,blocked,415);
  }catch(e){if(!(e instanceof ApiError)||e.status!==415)throw e;verdict='blocked';rejection=e;}
  await db.prepare('INSERT OR REPLACE INTO file_inspections(object_key,object_version,etag,policy,workspace,kind,name,mime,size,expected_digest,verdict) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .bind(s.key,s.version,s.etag,policy,f.workspace,f.kind,f.name,f.mime,f.size,f.digest||'',verdict).run();
  if(rejection)throw rejection;
}
export async function inspectObject(env,attachment){
  env=mediaEnvironment(env);
  const f=descriptor(attachment),bucket=segmentedBucket(env.BUCKET,env.DB);
  check(bucket,'Файловое хранилище недоступно.',503);
  const [s,row]=await Promise.all([snapshot(bucket,f),readStamp(env.DB,f.object_key)]);
  if(savedVerdict(row,f,s))return s;
  // Include parser scratch space; media containers are inspected without decoding frames.
  const estimate=f.mime.startsWith('video/')?26*mib:Math.min(scanBudget,s.size*3+2*mib);
  const digest=await withFileBudget(estimate,()=>scan(env.DB,bucket,f,s));return {...s,...digest&&{digest}};
}
export async function forgetInspections(db,keys){
  if(keys.length)await db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+keys.map(()=>'?').join(',')+')').bind(...keys).run();
}
export async function checkedMaterial(name,mime,raw){
  const bytes=raw instanceof Uint8Array?raw:new Uint8Array(raw);
  check(bytes.length>0&&bytes.length<=1350000&&['application/pdf','image/jpeg','image/png','image/webp'].includes(mime),blocked,415);
  await inspectBytes(name,mime,bytes);
  return bytes;
}
