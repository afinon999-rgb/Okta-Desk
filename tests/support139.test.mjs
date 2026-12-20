import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {pdfFile} from './media-samples.mjs';
import {allowedFile,collectionFileLimit} from '../src/collections.js';
const uid=()=>crypto.randomUUID();
async function fixture(t){
 const directory=await mkdtemp(path.join(tmpdir(),'support139-')),DB=database(),env={DB,BUCKET:localBucket(directory),TEAM_OWNER_EMAIL:'owner@test.invalid'},jobs=[];
 t.after(async()=>{await Promise.all(jobs);DB.close();await rm(directory,{force:true,recursive:true});});
 async function request(route,data,user='owner',method){
  const headers={origin:'https://synthetic.test','oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@test.invalid'};
  if(data&&!ArrayBuffer.isView(data)&&!(data instanceof FormData)){headers['content-type']='application/json';data=JSON.stringify(data);}
  else if(ArrayBuffer.isView(data))headers['content-type']='application/octet-stream';
  return handleApi(new Request('https://synthetic.test/api/'+route,{method:method||(data?'POST':'GET'),headers,...data&&{body:data}}),env,{waitUntil(p){jobs.push(p);}});
 }
 async function ok(...args){const r=await request(...args);assert.equal(r.status,200,await r.clone().text());return r.json();}
 for(const user of ['owner','peer']){await ok('format/choose',{...registrationDetails(user+'@test.invalid'),format:'brew',role:'barista'},user);await approveFixture(DB,user);}
 return {DB,ok,request,flush:async()=>{while(jobs.length)await Promise.all(jobs.splice(0));}};
}
test('instruction form stages PDF and video before atomic save; retries do not duplicate or overwrite newer edits',async t=>{
 const {DB,ok,request,flush}=await fixture(t),id=uid();
 const materialData={id,edit:false,kind:'guide',area:'bar',title:'Синтетическая инструкция',summary:'',steps:'',file:null,removeFile:false};
 const bytes=pdfFile(),file={id:uid(),name:'instruction.pdf',mime:'application/pdf',size:bytes.length};
 const data={id:uid(),material:id,materialData,files:[file]};
 assert.equal(allowedFile('guide-media',file.mime),true);assert.equal(collectionFileLimit('guide-media','video/mp4'),800*1024**2);
 await ok('material/media',{...data,action:'begin-form'});
 assert.equal(await DB.prepare('SELECT COUNT(*) n FROM materials WHERE id=?').bind(id).first('n'),0);
 assert.equal((await request('material/media',{...data,action:'save-form'})).status,409);
 assert.equal((await request('material/media',{...data,action:'begin-form'},'peer')).status,403);
 const session=uid();await ok('uploads/begin',{id:session,target:'entry',file});
 await ok('uploads/part?session='+session+'&index=0',bytes,'owner','PUT');await ok('uploads/finish',{id:session});await flush();
 const result=await ok('material/media',{...data,action:'save-form'});assert.equal(result.version,1);
 assert.deepEqual(await ok('material/media',{...data,action:'save-form'}),result);
 assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE branch=? AND status='ready'").bind(id).first('n'),1);
 assert.equal((await ok('material/media?id='+id)).files.length,1);
 const edit={...materialData,edit:true,version:1,title:'Новая версия',steps:'Сохранённый текст'};
 await ok('material',edit);
 const video=await readFile(new URL('./fixtures/ios-camera-note.mp4',import.meta.url));
 const next={id:uid(),material:id,materialData:edit,files:[{id:uid(),name:'video.mp4',mime:'video/mp4',size:video.length}]};
 assert.equal((await request('material/media',{...next,action:'begin-form'})).status,409);
 assert.equal(await DB.prepare('SELECT COUNT(*) n FROM board_entries WHERE id=?').bind(next.id).first('n'),0);
 assert.equal((await request('material/media',{...next,action:'save-form'})).status,409);
 assert.equal(await DB.prepare('SELECT version FROM materials WHERE id=?').bind(id).first('version'),2);
 assert.equal((await ok('material/media?id='+id)).files.length,1);
 const current={...edit,version:2,title:'Следующая версия'};
 const good={...next,id:uid(),materialData:current,files:[{...next.files[0],id:uid()}]};
 await ok('material/media',{...good,action:'begin-form'});await ok('entry/upload?id='+good.files[0].id,video,'owner','PUT');
 const edited=await ok('material/media',{...good,action:'save-form'});assert.equal(edited.version,3);
 assert.deepEqual(await ok('material/media',{...good,action:'save-form'}),edited);
 assert.equal((await ok('material/media?id='+id)).files.length,2);
});
test('staff contact returns only approved profile display fields inside the established format boundary',async t=>{
 const {DB,ok,request}=await fixture(t);
 const png=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url)),form=new FormData();
 form.set('kind','profile');form.set('version','0');form.set('file',new Blob([png],{type:'image/png'}),'avatar.png');await ok('avatar',form);
 const person=(await ok('account/contact?id=owner',undefined,'peer')).person;
 assert.equal(person.avatar_version,1);
 const picture=await request('avatar/profile?id=owner&v=1',undefined,'peer');assert.equal(picture.status,200);assert.deepEqual(Buffer.from(await picture.arrayBuffer()),png);
 assert.equal(person.workplace,'kirova');assert.equal(person.workplaces.length,1);assert(Object.hasOwn(person,'avatar_version'));
 assert(!Object.hasOwn(person,'email'));assert(!Object.hasOwn(person,'extra_workplaces'));
 await DB.prepare("UPDATE members SET home_format='fest',active_format='fest' WHERE id='owner'").run();
 assert.equal((await request('account/contact?id=owner',undefined,'peer')).status,404);
});

test('Apple QuickTime self-contained aliases and legacy meta are supported in complete and bounded validation',async()=>{
 const {validateStoredFile}=await import('../src/server/file-safety.js');
 const {validateStreamVideo}=await import('../src/server/stream-video-safety.js');
 for(const name of ['apple-mdta-hevc.mov','apple-mdta-h264.mov']){
  const bytes=await readFile(new URL('./fixtures/'+name,import.meta.url));
  for(const [declared,mime] of [[name,'video/quicktime'],['camera.mp4','video/mp4']]){
   validateStoredFile(declared,mime,bytes,'direct-video');
   await validateStreamVideo(bytes.length,mime,async(p,n)=>bytes.subarray(p,p+n));
  }
  const alias=bytes.indexOf(Buffer.from('alis'));assert(alias>0);
  assert.equal(bytes.readUInt32BE(alias-4),12);assert.equal(bytes.readUInt32BE(alias+4),1);
  for(const mutate of [b=>b.writeUInt32BE(0,alias+4),b=>b.writeUInt32BE(2,alias+4),b=>b.writeUInt32BE(13,alias-4),b=>b.write('urn ',alias)]){
   const corrupted=Buffer.from(bytes);mutate(corrupted);
   assert.throws(()=>validateStoredFile(name,'video/quicktime',corrupted,'direct-video'),e=>e.status===415);
   await assert.rejects(validateStreamVideo(corrupted.length,'video/quicktime',async(p,n)=>corrupted.subarray(p,p+n)),e=>e.status===415);
  }
 }
});
test('legacy ordinary task managers never acquire the independent task removal permission',async()=>{
 const {unpackRole}=await import('../src/server/role-profiles.js');
 const {canDo}=await import('../src/roles.js');
 const row={id:'custom:ordinary',lead:0,area:'bar',permissions:JSON.stringify(['tasks.manage']),version:1};
 const profile=unpackRole(row);
 assert(profile.permissions.includes('tasks.manage'));assert(!profile.permissions.includes('tasks.delete'));
 assert.equal(canDo({role:row.id,profile},'tasks.delete','bar'),false);
 const revoked=unpackRole({...row,lead:1,permissions:JSON.stringify(['tasks.manage','!tasks.delete'])});assert(!revoked.permissions.includes('tasks.delete'));
});

test('Apple H264 and HEVC notes send once and serve verified bytes to both participants',async t=>{
 const {ok,request}=await fixture(t),room=(await ok('direct',{person_id:'peer'})).id;
 for(const name of ['apple-mdta-hevc.mov','apple-mdta-h264.mov']){
  const bytes=await readFile(new URL('./fixtures/'+name,import.meta.url)),form=new FormData();
  form.set('token',uid());form.set('duration_ms','1200');form.set('file',new Blob([bytes],{type:'video/quicktime'}),name);
  const sent=await ok('video-message?topic='+encodeURIComponent(room),form);
  assert.deepEqual(await ok('video-message?topic='+encodeURIComponent(room),form),sent);
  for(const user of ['owner','peer']){
   const played=await request('video-note?message='+sent.seq,undefined,user);assert.equal(played.status,200);assert.deepEqual(Buffer.from(await played.arrayBuffer()),bytes);
   const row=(await ok('thread?id='+encodeURIComponent(room),undefined,user)).messages.find(m=>m.seq===sent.seq);assert.equal(row.video_note.duration_ms,1200);
  }
 }
});
test('reading in one session clears common, leadership and direct counters on another session snapshot',async t=>{
 const {ok}=await fixture(t);await ok('role',{id:'peer',role:'manager'});
 const common=(await ok('topic',{id:uid(),title:'Синтетическая общая тема',description:'',area:'all',region:'kmv',emoji:'☕'})).id;
 const lead=(await ok('topic',{id:uid(),kind:'lead',title:'Синтетическая тема руководства',description:'',area:'all',emoji:'☕'})).id;
 const direct=(await ok('direct',{person_id:'peer'})).id;
 for(const room of [common,lead,direct]){
  const {seq}=await ok('message',{token:uid(),topic_id:room,body:'Синтетическое непрочитанное'});
  let snapshot=await ok('state?chat=1',undefined,'peer');
  assert.equal([...snapshot.topics,...snapshot.rooms].find(t=>t.id===room).unread,1);
  await ok('read',{topic_id:room,seq},'peer');
  snapshot=await ok('state?chat=1',undefined,'peer');
  assert.equal([...snapshot.topics,...snapshot.rooms].find(t=>t.id===room).unread,0);
  const feed=await ok('activity?chat=all',undefined,'peer');assert(!feed.items.some(m=>m.seq===seq));
 }
});
