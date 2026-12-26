import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';
import {validateStoredFile} from '../src/server/file-safety.js';
import {validateStreamVideo} from '../src/server/stream-video-safety.js';
import {prepareUploadFile} from '../src/client/upload-file.js';
import {sweepUploads,uploadLifetime} from '../src/server/uploads.js';
import {sweepVoiceObjects} from '../src/server/voice-cleanup.js';
import {trainingVideoLimit,collectionFileLimit} from '../src/collections.js';
const uid=()=>crypto.randomUUID(),mib=1024**2,origin='https://media.test';
const mp4=await readFile(new URL('./fixtures/blue-frame.mp4',import.meta.url));
function padded(size){const tail=Buffer.alloc(size-mp4.length);tail.writeUInt32BE(tail.length);tail.write('free',4);return Buffer.concat([mp4,tail]);}
async function fixture(t){
  const folder=await mkdtemp(path.join(tmpdir(),'desk134-')),db=database(),base=localBucket(folder),env={DB:db,BUCKET:base,TEAM_OWNER_EMAIL:'owner@media.test'},jobs=[];
  t.after(async()=>{await Promise.all(jobs);db.close();await rm(folder,{recursive:true,force:true});});
  const ctx={waitUntil(task){jobs.push(task);}};
  async function response(route,data,{user='owner',method,headers:extra={}}={}){
    const headers={'Origin':origin,'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@media.test',...extra};
    if(data&&!ArrayBuffer.isView(data)&&!(data instanceof FormData)){headers['Content-Type']='application/json';data=JSON.stringify(data);}
    if(ArrayBuffer.isView(data))headers['Content-Type']='application/octet-stream';
    return handleApi(new Request(origin+'/api/'+route,{method:method||(data?'POST':'GET'),headers,...data&&{body:data}}),env,ctx);
  }
  async function ok(...args){const r=await response(...args);assert.equal(r.status,200,await r.clone().text());return r.json();}
  for(const user of ['owner','peer']){await ok('format/choose',{...registrationDetails(user+'@media.test'),format:'brew',role:'barista'},{user});await approveFixture(db,user);}
  async function flush(){while(jobs.length)await Promise.all(jobs.splice(0));}
  async function start(bytes,{target='entry',report,version=0,fileId=uid(),user='owner'}={}){
    const file={id:fileId,name:'media.mp4',mime:'video/mp4',size:bytes.length};
    if(target==='entry')await ok('entry/begin',{id:uid(),kind:'training',area:'bar',branch:'',day:'2026-12-20',title:'Синтетический урок',body:'Текст',files:[file]},{user});
    const id=uid();await ok('uploads/begin',{id,target,file,...target==='support'&&{report,version}},{user});
    for(let index=0;index<Math.ceil(bytes.length/(8*mib));index++)await ok('uploads/part?session='+id+'&index='+index,bytes.subarray(index*8*mib,(index+1)*8*mib),{method:'PUT',user});
    return {id,file};
  }
  const count=async()=> (await readdir(folder,{recursive:true,withFileTypes:true})).filter(f=>f.isFile()).length;
  return {db,base,env,response,ok,flush,start,count};
}

test('camera declarations canonicalize bytes while preserving compatible original names',async()=>{
  const png=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url));
  for(const [name,type] of [['camera','image/png'],['camera.jpg','image/jpeg'],['camera.png','image/jpeg']]){
    const p=await prepareUploadFile(new File([png],name,{type}));assert.equal(p.mime,'image/png');assert.equal(p.file.type,'image/png');assert.match(p.file.name,/\.png$/);validateStoredFile(p.file.name,p.mime,png);
  }
  const mov=await readFile(new URL('./fixtures/ios-camera-note.mov',import.meta.url));
  const p=await prepareUploadFile(new File([mov],'portrait.MOV',{type:'video/mp4'}));assert.equal(p.mime,'video/quicktime');assert.equal(p.file.name,'portrait.MOV');validateStoredFile(p.file.name,p.mime,mov);
  const exportFile=await prepareUploadFile(new File([mp4],'export.m4v',{type:'video/x-m4v'}));assert.equal(exportFile.mime,'video/mp4');assert.equal(exportFile.file.name,'export.m4v');
  const jpeg=await readFile(new URL('./fixtures/media134/scene.jpeg',import.meta.url));
  for(const [name,type] of [['camera','image/jpeg'],['camera.jfif','image/jpeg'],['scene.jpeg','image/jpg']]){const normalized=await prepareUploadFile(new File([jpeg],name,{type}));assert.equal(normalized.mime,'image/jpeg');assert.equal(normalized.file.name,name==='scene.jpeg'?name:'camera.jpg');validateStoredFile(normalized.file.name,normalized.mime,jpeg);}
  for(const [name,mime] of [['scene.heic','image/heic'],['scene.avif','image/avif']]){const data=await readFile(new URL('./fixtures/media134/'+name,import.meta.url)),normalized=await prepareUploadFile(new File([data],'MM.jpg',{type:'image/jpeg'}));assert.equal(normalized.mime,mime);validateStoredFile(normalized.file.name,normalized.mime,data);}
  assert.equal(trainingVideoLimit,170*mib);assert.equal(collectionFileLimit('training','video/mp4'),800*mib);
});

test('bounded video parser agrees with legacy complete-container checks and rejects corruption',async()=>{
  for(const [name,mime] of [['blue-frame.mp4','video/mp4'],['ios-camera-note.mov','video/quicktime'],['round-stream.webm','video/webm']]){
    const bytes=await readFile(new URL('./fixtures/'+name,import.meta.url));validateStoredFile(name,mime,bytes);
    let peak=0;await validateStreamVideo(bytes.length,mime,async(p,n)=>{peak=Math.max(peak,n);return bytes.subarray(p,p+n);});assert(peak<=8*mib);
    const corrupt=Buffer.from(bytes);corrupt.fill(0,0,8);assert.throws(()=>validateStoredFile(name,mime,corrupt),e=>e.status===415);await assert.rejects(validateStreamVideo(corrupt.length,mime,async(p,n)=>corrupt.subarray(p,p+n)),e=>e.status===415);
  }
});

test('binary chunk receipts, retry, real waitUntil, publication, 48h collection and range stay intact',async t=>{
  const {db,env,ok,response,flush,start,count}=await fixture(t),bytes=padded(10*mib);
  const {id,file}=await start(bytes);const part=await db.prepare("SELECT name FROM board_uploads WHERE entry_id=? AND position=0").bind('upload:'+id).first();
  assert.equal(part.name,createHash('sha256').update(bytes.subarray(0,8*mib)).digest('hex'));
  await ok('uploads/part?session='+id+'&index=0',bytes.subarray(0,8*mib),{method:'PUT'});
  assert.equal((await response('uploads/status?id='+id,undefined,{user:'peer'})).status,410);
  await ok('uploads/finish',{id});await flush();assert.equal((await ok('uploads/status?id='+id)).complete,true);
  const entry=await db.prepare('SELECT entry_id,object_key FROM board_uploads WHERE id=?').bind(file.id).first();await ok('entry/publish',{id:entry.entry_id});
  const before=await count(),clock=Date.now;
  try{Date.now=()=>clock()+48*3600000;await sweepVoiceObjects(env,{drain:true});await sweepUploads(env);await sweepVoiceObjects(env,{drain:true});}finally{Date.now=clock;}
  assert.equal(await count(),before);
  const ranged=await response('attachment?id='+file.id,undefined,{method:'GET'});assert.equal(ranged.status,200);assert.deepEqual(Buffer.from(await ranged.arrayBuffer()),bytes);
  const partResponse=await response('attachment?id='+file.id,undefined,{headers:{Range:'bytes=7-39'}});assert.equal(partResponse.status,206);assert.equal(partResponse.headers.get('Content-Range'),'bytes 7-39/'+bytes.length);assert.deepEqual(Buffer.from(await partResponse.arrayBuffer()),bytes.subarray(7,40));
  assert.equal((await response('attachment?id='+file.id,undefined,{headers:{Range:'bytes=999999999-'}})).status,416);
  const parent=await ok('entries?kind=training&area=bar');assert.equal(parent.entries.length,1);
});

test('cancel during background inspection cannot publish or strand data',async t=>{
  const {db,base,env,ok,flush,start,count}=await fixture(t),{id}=await start(padded(9*mib));
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),waiting=new Promise(resolve=>{entered=resolve;}),get=base.get;
  base.get=async(...args)=>{entered();await gate;return get(...args);};
  await ok('uploads/finish',{id});await waiting;await ok('uploads/cancel',{id});release();await flush();await sweepVoiceObjects(env,{drain:true});
  assert.equal(await count(),0);assert.equal(await db.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind IN ('upload-session','segmented-file')").first('n'),0);
});

test('failed inspection exits checking and stale checking can be reclaimed',async t=>{
  const {db,ok,flush,start}=await fixture(t),bad=await start(Buffer.alloc(1024));await ok('uploads/finish',{id:bad.id});await flush();
  const failed=await ok('uploads/status?id='+bad.id);assert.equal(failed.status,'draft');assert.equal(failed.error.status,415);
  const good=await start(mp4);await db.prepare("UPDATE board_entries SET status='checking',title='abandoned',day=? WHERE id=?").bind(String(Date.now()-200000),'upload:'+good.id).run();
  assert.equal((await ok('uploads/status?id='+good.id)).checking_stale,true);await ok('uploads/finish',{id:good.id});await flush();assert.equal((await ok('uploads/status?id='+good.id)).complete,true);
});

test('saved lessons append verified files atomically, preserve old files and reject stale edits',async t=>{
  const {ok,response}=await fixture(t),lesson=uid();await ok('entry/begin',{id:lesson,kind:'training',area:'bar',branch:'',day:'2026-12-20',title:'Урок',body:'Ранее сохранённый текст',files:[]});await ok('entry/publish',{id:lesson});
  const entry=(await ok('entries?kind=training&area=bar')).entries.find(e=>e.id===lesson),operation=uid(),file={id:uid(),name:'new.mp4',mime:'video/mp4',size:mp4.length};
  const fields={id:lesson,version:entry.version,operation,title:'Обновлённый урок',body:'Новый текст'};
  await ok('entry/files-begin',{...fields,files:[file]});await ok('entry/upload?id='+file.id,mp4,{method:'PUT'});
  const saved=await ok('entry/files-publish',fields);await ok('entry/files-publish',fields);
  const next=(await ok('entries?kind=training&area=bar')).entries.find(e=>e.id===lesson);assert.equal(next.title,fields.title);assert.equal(next.body,fields.body);assert.equal(next.files.length,1);assert.equal(next.version,saved.version);
  assert.equal((await response('entry/edit',{id:lesson,version:entry.version,title:'Устаревший',body:'Не сохранять'})).status,409);
  assert.equal((await response('entry/files-begin',{...fields,operation:uid(),files:[{...file,id:uid()}]},{user:'peer'})).status,403);
});

test('support staged video works with photos and the ordinary multipart cap stays 32 MiB',async t=>{
  const {ok,response,flush,start}=await fixture(t),report=uid(),video=await start(padded(9*mib),{target:'support',report});await ok('uploads/finish',{id:video.id});await flush();
  const png=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url)),form=new FormData();
  form.set('id',report);form.set('operation',uid());form.set('description','Синтетический видеоотчёт');form.set('file',new Blob([png],{type:'image/png'}),'screen.png');form.append('upload_session',video.id);
  await ok('support?media=1',form);await ok('support?media=1',form);
  const row=(await ok('support')).items.find(r=>r.id===report);assert.equal(row.attachments.length,1);assert.equal(row.has_image,1);
  const raw=await response('support/attachment?id='+report+'&file='+video.file.id);assert.equal(raw.status,200);assert.equal((await raw.arrayBuffer()).byteLength,9*mib);
  const plain=new FormData();plain.set('id',uid());plain.set('operation',uid());plain.set('description','Слишком большой multipart');plain.append('attachment',new Blob([Buffer.alloc(32*mib+1)],{type:'video/mp4'}),'large.mp4');
  assert.equal((await response('support?media=1',plain)).status,413);
});

test('oversize declarations fail without storage and role withdrawal during checking cannot attach',async t=>{
  const {db,base,env,response,ok,flush,start,count}=await fixture(t);
  const oversized={id:uid(),name:'large.mp4',mime:'video/mp4',size:800*mib+1};
  assert.equal((await response('entry/begin',{id:uid(),kind:'training',area:'bar',branch:'',day:'2026-12-20',title:'Лимит',body:'',files:[oversized]})).status,413);
  assert.equal((await response('uploads/begin',{id:uid(),target:'support',report:uid(),version:0,file:{...oversized,id:uid(),size:250*mib+1}})).status,413);assert.equal(await count(),0);
  await ok('role',{id:'peer',role:'barChef'});
  const staged=await start(mp4,{user:'peer'});let release,entered;
  const gate=new Promise(resolve=>{release=resolve;}),waiting=new Promise(resolve=>{entered=resolve;}),get=base.get;
  base.get=async(...args)=>{entered();await gate;return get(...args);};
  await ok('uploads/finish',{id:staged.id},{user:'peer'});await waiting;
  await db.prepare("UPDATE members SET role='barista' WHERE id='peer'").run();release();await flush();
  assert.equal(await db.prepare('SELECT object_key FROM board_uploads WHERE id=?').bind(staged.file.id).first('object_key'),null);
  const clock=Date.now;try{Date.now=()=>clock()+uploadLifetime+1;await sweepUploads(env);await sweepVoiceObjects(env,{drain:true});}finally{Date.now=clock;}
  assert.equal(await count(),0);
});

test('bucket deletion preserves scalar calls and batches ordinary and segmented objects once',async t=>{
  const {segmentedBucket,manifestId}=await import('../src/server/segmented-bucket.js');
  const {db}=await fixture(t);const calls=[];
  const bucket=segmentedBucket({async delete(keys){calls.push(keys);}},db);
  await bucket.delete('trash/one');await bucket.delete(['trash/two','trash/three']);
  assert.deepEqual(calls,['trash/one',['trash/two','trash/three']]);calls.length=0;
  const root='files/'+uid()+'/'+uid(),part='files/'+uid()+'/'+uid();
  await db.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES(?,'segmented-file','bar',?,'','','','owner',1,'ready','')").bind(manifestId(root),root).run();
  await db.prepare('UPDATE board_entries SET body=? WHERE id=?').bind(JSON.stringify({size:1,session:uid(),parts:[{key:part,size:1,etag:'e',version:'v'}]}),manifestId(root)).run();
  await bucket.delete(['trash/four',root,'trash/five']);
  assert.deepEqual(calls,[['trash/four',part,root,'trash/five']]);
  assert.equal(await db.prepare('SELECT id FROM board_entries WHERE id=?').bind(manifestId(root)).first(),null);
});

test('discarded empty sessions and temporary storage errors cannot block other upload cleanup',async t=>{
  const {db,env}=await fixture(t),bad='upload:'+uid(),discarded='upload:'+uid(),good='upload:'+uid();
  for(const [id,status,body] of [[bad,'draft',JSON.stringify({key:'trash/fail'})],[discarded,'discarded',''],[good,'draft',JSON.stringify({key:'trash/good'})]])
    await db.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES(?,'upload-session','bar','','','',?,'owner',1,?,'')").bind(id,body,status).run();
  const deleted=[];env.BUCKET={async delete(keys){if([keys].flat().includes('trash/fail'))throw new Error('Temporary storage failure');deleted.push(...[keys].flat());}};
  await sweepUploads(env);
  assert(deleted.includes('trash/good'));
  assert.equal(await db.prepare('SELECT id FROM board_entries WHERE id=?').bind(discarded).first(),null);
  assert.equal(await db.prepare('SELECT id FROM board_entries WHERE id=?').bind(good).first(),null);
  assert(await db.prepare('SELECT id FROM board_entries WHERE id=?').bind(bad).first());
  env.BUCKET.delete=async keys=>deleted.push(...[keys].flat());await sweepUploads(env);
  assert.equal(await db.prepare('SELECT id FROM board_entries WHERE id=?').bind(bad).first(),null);
});

test('staged PNGs preserve own feedback version and digest, retry and original bytes',async t=>{
  const {db,ok,response,flush}=await fixture(t),png=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url));
  const report=uid(),form=new FormData();
  form.set('id',report);form.set('description','Экран');await ok('support',form);
  await ok('support/update',{id:report,version:1,status:'in_progress',request_confirmation:true,response:'Проверьте'});
  const file={id:uid(),name:'shot.png',size:png.length,mime:'image/png'},id=uid();
  const begin={id,target:'support',report,version:2,file};
  assert.equal((await response('uploads/begin',{...begin,file:{...file,size:4*mib+1}})).status,413);
  await ok('uploads/begin',begin);
  await ok('uploads/part?session='+id+'&index=0',png,{method:'PUT'});
  await ok('uploads/finish',{id});await flush();
  const feedback=new FormData();feedback.set('id',report);feedback.set('operation',uid());feedback.set('version','2');
  feedback.set('feedback','Фото');feedback.append('upload_session',id);
  await ok('support/feedback?media=1',feedback);await ok('support/feedback?media=1',feedback);
  assert.equal((await ok('support')).items[0].feedback_files[0].files.length,1);
  const raw=await response('support/attachment?id='+report+'&file='+file.id);
  assert.equal(raw.status,200);assert.deepEqual(Buffer.from(await raw.arrayBuffer()),png);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='support-attachments' AND branch=?").bind(report).first('n'),1);
});
