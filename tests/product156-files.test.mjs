import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';
import {sha256} from '../src/server/common.js';
import {pdfFile} from './media-samples.mjs';
import {draftKey,editDraft,prepareSend,readDraft,finishSend,forgetDrafts} from '../src/client/drafts.js';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOU8GhiYGBgYmBgYGBgAAAKWADmTDgpwAAAAABJRU5ErkJggg==','base64');
async function fixture(t){
  const folder=await mkdtemp(path.join(tmpdir(),'desk-album-')),DB=database(),env={DB,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@test.invalid'};
  t.after(async()=>{DB.close();await rm(folder,{recursive:true,force:true});});
  function request(user,route,body,method,extra={}){
    const headers=new Headers(extra);if(user){headers.set('oai-authenticated-user-id',user);headers.set('oai-authenticated-user-email',user+'@test.invalid');}
    if(body&&!(body instanceof FormData)&&!(body instanceof Uint8Array)){headers.set('Content-Type','application/json');body=JSON.stringify(body);}
    return handleApi(new Request('https://desk.test/api/'+route,{headers,method:method||(body?'POST':'GET'),body}),env);
  }
  async function ok(...args){const result=await request(...args);assert.equal(result.status,200,await result.clone().text());return result.json();}
  for(const [id,format] of [['owner','brew'],['reader','brew'],['festival','fest']]){await ok(id,'format/choose',{...registrationDetails(id+'@test.invalid',format),format,role:'barista'});await approveFixture(DB,id);}
  await ok('owner','state');
  function album(token,files=[['one.png',png],['two.png',png]],topic='bar',user='owner'){
    const form=new FormData();form.set('message',JSON.stringify({token,body:'Общая подпись',mentions:[],delivery:'media'}));
    for(const [name,bytes] of files)form.append('file',new Blob([bytes],{type:name.endsWith('.png')?'image/png':'application/pdf'}),name);
    return request(user,'chat-file-message?topic='+encodeURIComponent(topic)+'&region=kmv',form);
  }
  return {DB,env,request,ok,album};
}
test('photo album is one atomic message with one caption; parallel retry preserves its reference and all original bytes',async t=>{
  const {DB,request,ok,album}=await fixture(t),token=crypto.randomUUID();
  const responses=await Promise.all([album(token),album(token)]);for(const r of responses)assert.equal(r.status,200,await r.clone().text());
  const [first,retry]=await Promise.all(responses.map(r=>r.json()));assert.equal(first.seq,retry.seq);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages WHERE token=?').bind(token).first('n'),1);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='chat-album'").first('n'),1);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id WHERE e.kind='chat-album'").first('n'),1);
  const row=(await ok('reader','thread?id=bar&region=kmv')).messages.find(m=>m.seq===first.seq);assert.equal(row.body,'Общая подпись');assert.equal(row.album.length,2);
  const extra=await DB.prepare("SELECT id FROM board_uploads WHERE entry_id='chat-album:'||?").bind(token).first('id');
  assert.equal((await request('reader','attachment?id='+extra)).status,404);assert.equal((await request('reader','entries?kind=chat-album')).status,400);
  for(const part of [0,1]){
    const response=await request('reader','chat-file?message='+first.seq+'&region=kmv&part='+part);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
    const range=await request('reader','chat-file?message='+first.seq+'&region=kmv&part='+part,null,'GET',{Range:'bytes=0-7'});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),png.subarray(0,8));
  }
  assert.equal((await request('reader','chat-file?message='+first.seq+'&region=domodedovo&part=1')).status,404);
  assert.equal((await request('festival','chat-file?message='+first.seq+'&part=1')).status,200);
  assert.equal((await album(token,[['one.png',png],['changed.png',png]])).status,409);
});
test('invalid, mixed and oversized albums never commit a partial message',async t=>{
  const {DB,album}=await fixture(t);
  for(const files of [[['one.png',png],['broken.png',Buffer.from('broken')]], [['one.png',png],['document.pdf',pdfFile()]],Array.from({length:11},(_,i)=>[i+'.png',png]),[['one.png',png],['large.png',Buffer.alloc(15*1024*1024)]]]){
    const response=await album(crypto.randomUUID(),files);assert.ok(response.status>=400);assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),0);
  }
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='chat-album'").first('n'),0);
});
test('album forwarding copies the whole set; deleting source leaves destination intact, then retiring its topic keeps the inaccessible archive',async t=>{
  const {DB,env,request,ok,album}=await fixture(t),source=await (await album(crypto.randomUUID())).json();
  const destination=crypto.randomUUID();await ok('owner','topic',{id:destination,title:'Копия альбома',area:'bar'});
  const forwarded=await ok('owner','chat/forward?region=kmv',{source:source.seq,topic_id:destination,token:crypto.randomUUID()});
  assert.equal((await ok('reader','thread?id='+destination+'&region=kmv')).messages[0].album.length,2);
  const originalKeys=(await DB.prepare('SELECT object_key FROM chat_files WHERE message_seq=? UNION SELECT f.object_key FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id JOIN messages m ON e.id=\'chat-album:\'||m.token WHERE m.seq=?').bind(source.seq,source.seq).all()).results.map(r=>r.object_key);
  await ok('owner','message/delete?region=kmv',{topic_id:'bar',seq:source.seq});for(const key of originalKeys)assert.equal(await env.BUCKET.head(key),null);
  assert.equal((await request('reader','chat-file?message='+source.seq+'&part=1&region=kmv')).status,404);
  assert.equal((await request('reader','chat-file?message='+forwarded.seq+'&part=1&region=kmv')).status,200);
  const info=await ok('owner','topic/removal?id='+destination+'&region=kmv');await ok('owner','topic/remove?region=kmv',{id:destination,confirm:destination,through_seq:info.through_seq});
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='chat-album'").first('n'),1);assert.equal((await request('reader','chat-file?message='+forwarded.seq+'&part=1&region=kmv')).status,404);
});
test('staff directory exposes approved contacts and workplaces without roles, private notes or management',async t=>{
  const {DB,request,ok}=await fixture(t);await DB.prepare("UPDATE staff_registration SET workplace='kirova',workplace_name='Кирова',extra_workplaces=? WHERE member_id='owner'").bind(JSON.stringify([{id:'internal:prep-kitchen',name:'ЗЦ'}])).run();
  const list=await ok('reader','account/contact-directory'),owner=list.members.find(row=>row.id==='owner');assert.equal(owner.workplace_name,'Кирова');assert.equal(owner.workplaces.length,2);
  assert.doesNotMatch(JSON.stringify(list),/role|email|birth_date|owner_note|password/);assert.ok(!list.members.some(row=>row.id==='festival'));
  const contact=(await ok('reader','account/contact?id=owner')).person;assert.ok(!('role' in contact));
  assert.equal((await request('reader','account/staff-profile?id=owner')).status,403);
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='reader'").run();assert.equal((await request('reader','account/contact-directory')).status,403);
});
test('album drafts retain every file and one token after an uncertain send; changing or removing one photo changes the operation',()=>{
  const key=draftKey('album-fixture','bar'),files=[new File([png],'one.png',{type:'image/png'}),new File([png],'two.png',{type:'image/png'})];
  editDraft(key,{text:'Подпись',files});const sent=prepareSend(key);assert.equal(sent.files.length,2);assert.equal(prepareSend(key).token,sent.token);
  editDraft(key,{files:[files[1]]});assert.equal(readDraft(key).file,files[1]);assert.equal(readDraft(key).files,undefined);assert.equal(readDraft(key).text,'Подпись');assert.notEqual(prepareSend(key).token,sent.token);
  finishSend(key,sent.token);assert.equal(readDraft(key).file,files[1]);forgetDrafts('album-fixture',{sessionStorage:{length:0}});
});
test('existing bot paths cover writeoff photos and material ranges; scope revocation blocks GET, HEAD and Range',async t=>{
  const {DB,env,request,ok}=await fixture(t),grant=crypto.randomUUID(),raw='okb_'+'d'.repeat(64),headers={'X-Okta-Token':raw};
  await DB.prepare("INSERT INTO assistant_grants(id,name,channel,requested_by,scopes,days,status,created_at,approved_by,expires_at,workspace,digest) VALUES(?,'Synthetic','api','owner',?,7,'active',1,'owner',?,'brew',?)").bind(grant,JSON.stringify(['writeoffs.read','guides.read']),Date.now()+3600000,await sha256(raw)).run();
  const material=crypto.randomUUID(),pdf=pdfFile();await ok('owner','material',{id:material,area:'bar',kind:'guide',title:'Документ',steps:'Содержание',file:{type:'application/pdf',name:'original.pdf',data:pdf.toString('base64')}});
  const file=crypto.randomUUID(),entry=crypto.randomUUID(),key='files/'+file+'/'+crypto.randomUUID();await env.BUCKET.put(key,png);
  await DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES(?,'writeoff','','kirova','2030-01-01','Списание','{\"quantity\":\"1\",\"unit\":\"kg\"}','owner',1,'ready','','brew')").bind(entry).run();
  await DB.prepare('INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES(?,?,0,\'photo.png\',\'image/png\',?,?)').bind(file,entry,png.length,key).run();
  const listed=await request(null,'assistant/run',{tool:'writeoff_list',arguments:{branch:'kirova'}},'POST',headers);assert.equal(listed.status,200,await listed.clone().text());const download=(await listed.json()).entries[0].files[0].download_path;assert.equal(download,'/api/assistant/file?id='+file);
  for(const [route,bytes] of [[download,png],['/api/assistant/material-file?id='+material,pdf]]){
    const range=await request(null,route.slice('/api/'.length),null,'GET',{...headers,Range:'bytes=0-7'});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),bytes.subarray(0,8));
    const head=await request(null,route.slice('/api/'.length),null,'HEAD',headers);assert.equal(head.status,200);assert.equal((await head.arrayBuffer()).byteLength,0);
  }
  const chunk=await request(null,'assistant/run',{tool:'read_file_chunk',arguments:{file_id:file,offset:8}},'POST',headers);assert.equal(chunk.status,200,await chunk.clone().text());const value=await chunk.json();assert.deepEqual(Buffer.from(value.data,'base64'),png.subarray(8));assert.equal(value.next_offset,null);assert.equal(value.size,png.length);
  await DB.prepare("UPDATE assistant_grants SET scopes='[]' WHERE id=?").bind(grant).run();
  assert.equal((await request(null,'assistant/run',{tool:'read_file_chunk',arguments:{file_id:file}},'POST',headers)).status,403);
  for(const method of ['GET','HEAD'])for(const route of [download,'/api/assistant/material-file?id='+material])assert.equal((await request(null,route.slice('/api/'.length),null,method,{...headers,Range:'bytes=0-7'})).status,403);
});
test('partial object upload failure leaves no album references and permits one clean retry',async t=>{
  const {DB,env,album}=await fixture(t),original=env.BUCKET,keys=[];let calls=0;
  env.BUCKET={...original,async put(key,bytes,options){keys.push(key);const object=await original.put(key,bytes,options);if(++calls===2)throw Error('Synthetic second put failure');return object;}};
  const token=crypto.randomUUID(),photos=Array.from({length:10},(_,i)=>[i+'.png',png]);assert.equal((await album(token,photos)).status,500);assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),0);for(const key of keys)assert.equal(await original.head(key),null);
  env.BUCKET=original;const retried=await album(token);assert.equal(retried.status,200,await retried.clone().text());assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),1);
});
test('a transferred access change during album upload prevents every message and attachment reference',async t=>{
  const {DB,env,album}=await fixture(t),original=env.BUCKET;let done=false;
  env.BUCKET={...original,async put(...args){const object=await original.put(...args);if(!done){done=true;await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='reader'").run();}return object;}};
  const response=await album(crypto.randomUUID(),undefined,'bar','reader');assert.ok(response.status>=400);assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),0);assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='chat-album'").first('n'),0);
});
test('portable originals within the allowed limit avoid canvas; required normalization still creates a fresh raster',async t=>{
  const {prepareCameraPhoto}=await import('../src/client/camera-photo.js');
  const source=new File([png,new Uint8Array(600000)],'source.png',{type:'image/png'}),oldImage=globalThis.Image,oldDocument=globalThis.document;let decoded=0;
  globalThis.Image=class{naturalWidth=2;naturalHeight=2;async decode(){decoded++;}};
  globalThis.document={createElement:()=>({getContext:()=>({drawImage(){},fillRect(){}}),toBlob:callback=>callback(new Blob([png],{type:'image/png'}))})};
  t.after(()=>{if(oldImage===undefined)delete globalThis.Image;else globalThis.Image=oldImage;if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;});
  const kept=await prepareCameraPhoto(source);assert.equal(kept.file,source);assert.equal(decoded,0);
  const normalized=await prepareCameraPhoto(source,2*1024*1024,{normalize:true});assert.notEqual(normalized.file,source);assert.equal(decoded,1);assert.equal(normalized.mime,'image/png');
});
test('removing the author preserves committed album history for remaining participants',async t=>{
  const {request,ok,album}=await fixture(t);const sent=await album(crypto.randomUUID(),undefined,'bar','reader');assert.equal(sent.status,200);const {seq}=await sent.json();
  await ok('owner','account/delete',{id:'reader',confirm:true},undefined,{Origin:'https://desk.test'});
  const history=await ok('owner','thread?id=bar&region=kmv');assert.equal(history.messages.find(m=>m.seq===seq).album.length,2);
  const photo=await request('owner','chat-file?message='+seq+'&part=1&region=kmv');assert.equal(photo.status,200);assert.deepEqual(Buffer.from(await photo.arrayBuffer()),png);
});
test('ordinary message retention deletes every album object and its private manifest together',async t=>{
  const {DB,env,album}=await fixture(t);await album(crypto.randomUUID());
  const keys=(await DB.prepare('SELECT object_key FROM chat_files UNION SELECT object_key FROM board_uploads').all()).results.map(row=>row.object_key);
  await DB.prepare('UPDATE messages SET created_at=?').bind(Date.now()-280*86400000).run();
  const {expireJournalData}=await import('../src/server/journal-retention.js');await expireJournalData(env);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),0);assert.equal(await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='chat-album'").first('n'),0);
  for(const key of keys)assert.equal(await env.BUCKET.head(key),null);
});
test('lost response after an album commit retains all references and retries with the same single message',async t=>{
  const {DB,env,album}=await fixture(t),batch=DB.batch.bind(DB);let fail=true;
  DB.batch=async statements=>{const result=await batch(statements);if(fail&&await DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='chat-album'").first('n')===1){fail=false;throw Error('Synthetic loss after album commit');}return result;};
  const token=crypto.randomUUID(),photos=Array.from({length:10},(_,i)=>[i+'.png',png]);assert.equal((await album(token,photos)).status,500);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),1);assert.equal((await album(token,photos)).status,200);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),1);
  const keys=(await DB.prepare('SELECT object_key FROM chat_files UNION SELECT object_key FROM board_uploads').all()).results.map(row=>row.object_key);assert.equal(keys.length,10);for(const key of keys)assert.ok(await env.BUCKET.head(key));
});
for(const count of [7,10])test('one '+count+'-photo collection keeps all positions through parallel retry and forwarding',async t=>{
 const {DB,request,ok,album}=await fixture(t),token=crypto.randomUUID(),files=Array.from({length:count},(_,i)=>['photo-'+i+'.png',png]);
 const replies=await Promise.all([album(token,files),album(token,files)]);for(const r of replies)assert.equal(r.status,200,await r.clone().text());const {seq}=await replies[0].json();assert.equal((await replies[1].json()).seq,seq);
 assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages WHERE token=?').bind(token).first('n'),1);
 const source=(await ok('reader','thread?id=bar&region=kmv')).messages.find(row=>row.seq===seq);assert.deepEqual(source.album.map(file=>file.part),Array.from({length:count},(_,i)=>i));
 const destination=crypto.randomUUID();await ok('owner','topic',{id:destination,title:'Коллекция',area:'bar'});const forwarded=await ok('owner','chat/forward?region=kmv',{source:seq,topic_id:destination,token:crypto.randomUUID()});
 for(const message of [seq,forwarded.seq])for(let part=0;part<count;part++){const photo=await request('reader','chat-file?message='+message+'&region=kmv&part='+part);assert.equal(photo.status,200);assert.deepEqual(Buffer.from(await photo.arrayBuffer()),png);}
 for(const part of ['','10','-1','01','1e0','+1','1&part=2'])assert.equal((await request('reader','chat-file?message='+seq+'&region=kmv&part='+part)).status,400);
 await ok('owner','message/delete?region=kmv',{topic_id:'bar',seq});assert.equal((await request('reader','chat-file?message='+seq+'&region=kmv&part=0')).status,404);assert.equal((await request('reader','chat-file?message='+forwarded.seq+'&region=kmv&part='+(count-1))).status,200);
});
for(const remove of ['last','all'])test('forwarding rejects an incomplete collection '+remove+' before copying any file',async t=>{
 const {DB,env,request,ok,album}=await fixture(t),{seq}=await (await album(crypto.randomUUID(),Array.from({length:3},(_,i)=>[i+'.png',png]))).json();
 await DB.prepare("DELETE FROM board_uploads WHERE entry_id IN(SELECT 'chat-album:'||token FROM messages WHERE seq=?)"+(remove==='last'?' AND position=1':'')).bind(seq).run();
 const destination=crypto.randomUUID();await ok('owner','topic',{id:destination,title:'Неполная коллекция',area:'bar'});let puts=0;const put=env.BUCKET.put.bind(env.BUCKET);env.BUCKET.put=(...args)=>{puts++;return put(...args);};
 assert.equal((await request('owner','chat/forward?region=kmv',{source:seq,topic_id:destination,token:crypto.randomUUID()})).status,409);assert.equal(puts,0);
});

test('explicit structural rejection identifies only its album frame and commits nothing',async t=>{
 const {DB,request}=await fixture(t),jpeg=Buffer.from(/const jpeg=Buffer.from\('([^']+)'/.exec((await import('node:fs')).readFileSync(new URL('./file-safety.test.mjs',import.meta.url),'utf8'))[1],'base64'),form=new FormData();form.set('message',JSON.stringify({token:crypto.randomUUID(),body:'Подпись',delivery:'media'}));form.append('file',new Blob([png],{type:'image/png'}),'one.png');form.append('file',new Blob([jpeg,Buffer.from('extra')],{type:'image/jpeg'}),'two.jpg');
 const response=await request('owner','chat-file-message?topic=bar&region=kmv',form);assert.equal(response.status,415);assert.deepEqual(await response.json(),{error:'Файл повреждён или содержит неподдерживаемые элементы. Сохраните его в обычном формате и попробуйте ещё раз.',code:'unsupported_file_structure',fileIndex:1});assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages').first('n'),0);
});

for(const reverse of [false,true])test('Live Photo pair retains photo and MOV atomically, canonical order and forwarding; reverse='+reverse,async t=>{
 const {DB,request,ok}=await fixture(t),{readFile}=await import('node:fs/promises'),movie=await readFile(new URL('./fixtures/ios-camera-note.mov',import.meta.url));
 const send=async(token,broken=false,stem='Live')=>{
  const form=new FormData();form.set('message',JSON.stringify({token,body:'Live Photo',delivery:'media'}));
  const parts=[['Live.png',png,'image/png'],[stem+'.MOV',broken?Buffer.from('bad'):movie,'video/quicktime']];if(reverse)parts.reverse();
  for(const [name,bytes,type] of parts)form.append('file',new Blob([bytes],{type}),name);
  return request('owner','chat-file-message?topic=bar&region=kmv',form);
 };
 assert.equal((await send(crypto.randomUUID(),true)).status,415);assert.equal(await DB.prepare('SELECT count(*) n FROM messages').first('n'),0);
 assert.equal((await send(crypto.randomUUID(),false,'Other')).status,415);assert.equal(await DB.prepare('SELECT count(*) n FROM messages').first('n'),0);
 const token=crypto.randomUUID(),result=await send(token);assert.equal(result.status,200,await result.clone().text());const {seq}=await result.json();assert.equal((await (await send(token)).json()).seq,seq);
 const message=(await ok('reader','thread?id=bar&region=kmv')).messages.find(row=>row.seq===seq);assert.deepEqual(message.album.map(file=>file.name),['Live.png','Live.MOV']);
 const destination=crypto.randomUUID();await ok('owner','topic',{id:destination,title:'Live destination',area:'bar'});const forwarded=await ok('owner','chat/forward?region=kmv',{source:seq,topic_id:destination,token:crypto.randomUUID()});
 for(const messageSeq of [seq,forwarded.seq])for(const part of [0,1]){
  const result=await request('reader','chat-file?message='+messageSeq+'&part='+part+'&region=kmv&view=1');assert.equal(result.status,200);assert.deepEqual(Buffer.from(await result.arrayBuffer()),part?movie:png);
  assert.equal((await request('festival','chat-file?message='+messageSeq+'&part='+part+'&region=kmv')).status,200);
 }
});
