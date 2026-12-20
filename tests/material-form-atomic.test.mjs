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
import {sweepUploads,uploadLifetime} from '../src/server/uploads.js';
const uid=()=>crypto.randomUUID(),mib=1024**2;
async function fixture(t){
 const directory=await mkdtemp(path.join(tmpdir(),'material-atomic-')),DB=database(),env={DB,BUCKET:localBucket(directory),TEAM_OWNER_EMAIL:'owner@test.invalid'},jobs=[],queries=new WeakMap();
 t.after(async()=>{await flush();DB.close();await rm(directory,{force:true,recursive:true});});
 const prepare=DB.prepare.bind(DB);
 function tag(statement,sql){queries.set(statement,sql);const bind=statement.bind;statement.bind=(...values)=>tag(bind(...values),sql);return statement;}
 DB.prepare=sql=>tag(prepare(sql),sql);
 async function request(route,data,user='owner',method){
  const headers={origin:'https://synthetic.test','oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@test.invalid'};
  if(data&&!ArrayBuffer.isView(data)){headers['content-type']='application/json';data=JSON.stringify(data);}
  else if(data)headers['content-type']='application/octet-stream';
  return handleApi(new Request('https://synthetic.test/api/'+route,{method:method||(data?'POST':'GET'),headers,...data&&{body:data}}),env,{waitUntil(p){jobs.push(p);}});
 }
 async function ok(...args){const r=await request(...args);assert.equal(r.status,200,await r.clone().text());return r.json();}
 async function flush(){while(jobs.length)await Promise.all(jobs.splice(0));}
 for(const user of ['owner','peer']){await ok('format/choose',{...registrationDetails(user+'@test.invalid'),format:'brew',role:'barista'},user);await approveFixture(DB,user);}
 function beforeCommit(operation,pattern=/^(?:UPDATE materials SET|INSERT OR IGNORE INTO materials\()/){
  const batch=DB.batch.bind(DB);let fired=false;
  DB.batch=async statements=>{
   if(statements.some(s=>pattern.test(queries.get(s)||''))){
    DB.batch=batch;fired=true;await operation();
   }
   return batch(statements);
  };
  return ()=>assert(fired,'the race must run after inspection and immediately before the parent transaction');
 }
 const material=(fields={})=>({id:uid(),edit:false,kind:'guide',area:'bar',title:'Синтетическая инструкция',summary:'',steps:'',file:null,removeFile:false,...fields});
 async function stage(materialData,{user='owner',count=1,bytes=pdfFile(),name='instruction.pdf',mime='application/pdf'}={}){
  const data={id:uid(),material:materialData.id,materialData,files:Array.from({length:count},()=>({id:uid(),name,mime,size:bytes.length}))},sessions=[];
  await ok('material/media',{...data,action:'begin-form'},user);
  for(const file of data.files){
   const session=uid();sessions.push(session);await ok('uploads/begin',{id:session,target:'entry',file:{id:file.id}},user);
   for(let index=0;index<Math.ceil(bytes.length/(8*mib));index++)await ok('uploads/part?session='+session+'&index='+index,bytes.subarray(index*8*mib,(index+1)*8*mib),user,'PUT');
   await ok('uploads/finish',{id:session},user);await flush();assert.equal((await ok('uploads/status?id='+session,undefined,user)).complete,true);
  }
  return {data,sessions};
 }
 return {DB,env,ok,request,flush,beforeCommit,material,stage};
}
for(const race of ['cancel','cleanup','replace','remove','append'])test('new instruction cannot publish if a checked file changes immediately before commit: '+race,async t=>{
 const {DB,env,ok,request,beforeCommit,material,stage}=await fixture(t),draft=material(),{data,sessions}=await stage(draft,{count:2});
 const checked=await DB.prepare('SELECT * FROM board_uploads WHERE id=?').bind(data.files[1].id).first();
 const raced=beforeCommit(async()=>{
  if(race==='cancel')await ok('uploads/cancel',{id:sessions[1]});
  if(race==='cleanup'){await DB.prepare('UPDATE board_entries SET created_at=? WHERE id=?').bind(Date.now()-uploadLifetime-1,'upload:'+sessions[1]).run();await sweepUploads(env);}
  if(race==='replace')await DB.prepare('UPDATE board_uploads SET object_key=? WHERE id=?').bind('files/'+checked.id+'/'+uid(),checked.id).run();
  if(race==='remove')await DB.prepare('DELETE FROM board_uploads WHERE id=?').bind(checked.id).run();
  if(race==='append')await DB.prepare('INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES(?,?,?,?,?,?,?)').bind(uid(),data.id,2,checked.name,checked.mime,checked.size,checked.object_key).run();
 });
 const response=await request('material/media',{...data,action:'save-form'});raced();assert.equal(response.status,409,await response.text());
 assert.equal(await DB.prepare('SELECT COUNT(*) n FROM materials WHERE id=?').bind(draft.id).first('n'),0);
 assert.equal(await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(data.id).first('status'),'draft');
});
test('cancelled checked upload cannot change an existing parent title, department or version',async t=>{
 const {DB,ok,request,beforeCommit,material,stage}=await fixture(t),draft=material({steps:'Исходный текст'});await ok('material',draft);
 const edit={...draft,edit:true,version:1,title:'Не сохранять',area:'kitchen'}, {data,sessions}=await stage(edit);
 const raced=beforeCommit(()=>ok('uploads/cancel',{id:sessions[0]}));
 assert.equal((await request('material/media',{...data,action:'save-form'})).status,409);raced();
 const stored=await DB.prepare('SELECT title,area,version FROM materials WHERE id=?').bind(draft.id).first();
 assert.deepEqual({...stored},{title:draft.title,area:'bar',version:1});
});
test('a ready PDF belonging to this instruction permits a textless title edit, without accepting empty or foreign drafts',async t=>{
 const {DB,ok,request,material,stage}=await fixture(t),draft=material(),{data}=await stage(draft);await ok('material/media',{...data,action:'save-form'});
 assert.equal((await ok('material',{...draft,edit:true,version:1,title:'Новый заголовок'})).version,2);
 assert.equal((await ok('material/media?id='+draft.id)).files.length,1);
 assert.equal((await request('material',material())).status,400);
 const empty=material({steps:'Убрать текст'});await ok('material',empty);
 assert.equal((await request('material',{...empty,edit:true,version:1,steps:''})).status,400);
 await stage({...empty,edit:true,version:1,steps:''});
 assert.equal((await request('material',{...empty,edit:true,version:1,steps:''})).status,400,'a checked but unpublished attachment is not retained content');
 assert.equal(await DB.prepare('SELECT version FROM materials WHERE id=?').bind(empty.id).first('version'),1);
});
test('a retained ready PDF disappearing before a title edit cannot leave an empty instruction',async t=>{
 const {DB,ok,request,beforeCommit,material,stage}=await fixture(t),draft=material(),{data}=await stage(draft);await ok('material/media',{...data,action:'save-form'});
 const raced=beforeCommit(()=>DB.prepare('DELETE FROM board_uploads WHERE id=?').bind(data.files[0].id).run());
 assert.equal((await request('material',{...draft,edit:true,version:1,title:'Не сохранять'})).status,409);raced();
 assert.equal(await DB.prepare('SELECT title FROM materials WHERE id=?').bind(draft.id).first('title'),draft.title);
});
test('an authorized department change with video above the chunk threshold publishes once',async t=>{
 const {DB,ok,material,stage}=await fixture(t),draft=material({steps:'Исходный текст'});await ok('material',draft);
 const mp4=await readFile(new URL('./fixtures/blue-frame.mp4',import.meta.url)),tail=Buffer.alloc(9*mib-mp4.length);tail.writeUInt32BE(tail.length);tail.write('free',4);
 const bytes=Buffer.concat([mp4,tail]),edit={...draft,edit:true,version:1,area:'kitchen',title:'Новая кухня'}, {data}=await stage(edit,{bytes,name:'video.mp4',mime:'video/mp4'});
 const saved=await ok('material/media',{...data,action:'save-form'});assert.equal(saved.version,2);assert.deepEqual(await ok('material/media',{...data,action:'save-form'}),saved);
 const stored=await DB.prepare('SELECT area,title,version FROM materials WHERE id=?').bind(draft.id).first();assert.deepEqual({...stored},{area:'kitchen',title:edit.title,version:2});
 const files=(await ok('material/media?id='+draft.id)).files;assert.equal(files.length,1);assert.equal(files[0].size,9*mib);
});
test('both departments and the source version must still authorize a staged upload',async t=>{
 const {DB,ok,request,material}=await fixture(t),draft=material({steps:'Исходный текст'});await ok('material',draft);
 await ok('role',{id:'peer',role:'manager'});
 const edit={...draft,edit:true,version:1,area:'kitchen'},file={id:uid(),name:'video.mp4',mime:'video/mp4',size:9*mib},data={id:uid(),material:draft.id,materialData:edit,files:[file]};
 await ok('material/media',{...data,action:'begin-form'},'peer');
 for(const role of ['barChef','kitchenChef']){
  await ok('role',{id:'peer',role});
  assert.equal((await request('uploads/begin',{id:uid(),target:'entry',file:{id:file.id}},'peer')).status,403,role+' cannot move between these departments');
  assert.equal((await request('material/media',{...data,action:'begin-form'},'peer')).status,403);
 }
 await ok('role',{id:'peer',role:'manager'});await ok('material',{...draft,edit:true,version:1,title:'Актуальная версия'});
 assert.equal((await request('uploads/begin',{id:uid(),target:'entry',file:{id:file.id}},'peer')).status,409);
 assert.equal((await request('material/media',{...data,action:'save-form'},'peer')).status,409);
 assert.equal(await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(data.id).first('status'),'draft');
});
test('a role change immediately before the department move transaction blocks parent and attachment publication',async t=>{
 const {DB,ok,request,beforeCommit,material,stage}=await fixture(t),draft=material({steps:'Исходный текст'});await ok('material',draft);await ok('role',{id:'peer',role:'manager'});
 const {data}=await stage({...draft,edit:true,version:1,area:'kitchen'},{user:'peer'});
 const raced=beforeCommit(()=>DB.prepare("UPDATE members SET role='barChef' WHERE id='peer'").run());
 assert.equal((await request('material/media',{...data,action:'save-form'},'peer')).status,403);raced();
 assert.equal(await DB.prepare('SELECT version FROM materials WHERE id=?').bind(draft.id).first('version'),1);
 assert.equal(await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(data.id).first('status'),'draft');
});

for(const race of ['cancel','replace'])test('append-only guide attachments also pin the exact inspected keys: '+race,async t=>{
 const {DB,ok,request,flush,beforeCommit,material}=await fixture(t),draft=material({steps:'Исходный текст'});await ok('material',draft);
 const bytes=pdfFile(),file={id:uid(),name:'extra.pdf',mime:'application/pdf',size:bytes.length},data={id:uid(),material:draft.id};
 await ok('material/media',{...data,action:'begin',files:[file]});
 const session=uid();await ok('uploads/begin',{id:session,target:'entry',file:{id:file.id}});await ok('uploads/part?session='+session+'&index=0',bytes,'owner','PUT');await ok('uploads/finish',{id:session});await flush();
 const raced=beforeCommit(async()=>{
  if(race==='cancel')await ok('uploads/cancel',{id:session});
  else await DB.prepare('UPDATE board_uploads SET object_key=? WHERE id=?').bind('files/'+file.id+'/'+uid(),file.id).run();
 },/^UPDATE board_entries SET status='ready' WHERE status='draft'/);
 assert.equal((await request('material/media',{...data,action:'publish'})).status,409);raced();
 assert.equal(await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(data.id).first('status'),'draft');
 assert.equal((await ok('material/media?id='+draft.id)).files.length,0);
 assert.equal(await DB.prepare('SELECT version FROM materials WHERE id=?').bind(draft.id).first('version'),1);
});
test('a newer parent committed after inspection cannot be overwritten by a department move',async t=>{
 const {DB,ok,request,beforeCommit,material,stage}=await fixture(t),draft=material({steps:'Исходный текст'});await ok('material',draft);
 const {data}=await stage({...draft,edit:true,version:1,area:'kitchen',title:'Устаревший перенос'});
 const raced=beforeCommit(()=>ok('material',{...draft,edit:true,version:1,title:'Новая параллельная редакция'}));
 assert.equal((await request('material/media',{...data,action:'save-form'})).status,409);raced();
 const stored=await DB.prepare('SELECT area,title,version FROM materials WHERE id=?').bind(draft.id).first();
 assert.deepEqual({...stored},{area:'bar',title:'Новая параллельная редакция',version:2});
 assert.equal(await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(data.id).first('status'),'draft');
});
