import {mp4,pdfFile,officeFile,wordType,excelType} from './media-samples.mjs';
import test from 'node:test';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import worker from '../dist/server/index.js';
import { database } from '../scripts/local-db.mjs';
import { localBucket } from '../scripts/local-bucket.mjs';
import { sha256 } from '../src/server/common.js';
import { cafeDay,dayDelta } from '../src/shared.js';
import {trainingVideoLimit,collectionFileLimit,photoLimit} from '../src/collections.js';
import {readMaterialText,writeMaterialText} from '../src/material-text.js';
import {commonChatId} from '../src/topics.js';

const today=cafeDay(),origin='https://okta-board.test';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOU8GhiYGBgYmBgYGBgAAAKWADmTDgpwAAAAABJRU5ErkJggg==','base64');
const id=()=>crypto.randomUUID();
async function fixture(t){
  const folder=await mkdtemp(path.join(tmpdir(),'board-files-')),DB=database();
  const env={DB,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@example.test'};
  t.after(async()=>{DB.close();await rm(folder,{recursive:true,force:true});});
  const ready=new Set();
  async function request(user,route,options={}){
    const headers=new Headers(options.headers);
    if(user){headers.set('oai-authenticated-user-id',user);headers.set('oai-authenticated-user-email',user+'@example.test');}
    if(user&&!ready.has(user)){
      const h=new Headers(headers);h.set('Content-Type','application/json');
      const r=await worker.fetch(new Request(origin+'/api/format/choose',{method:'POST',headers:h,body:JSON.stringify({...registrationDetails(h.get('oai-authenticated-user-email')),format:'brew',role:'barista'})}),env);
      assert.equal(r.status,200);await approveFixture(DB,user);ready.add(user);
    }
    let body=options.raw;
    if(options.json!==undefined){body=JSON.stringify(options.json);headers.set('Content-Type','application/json');}
    return worker.fetch(new Request(origin+route,{method:options.method||(body===undefined?'GET':'POST'),headers,body,...(body instanceof ReadableStream&&{duplex:'half'})}),env);
  }
  async function ok(user,route,options={}){
    const r=await request(user,route,options);assert.equal(r.status,200,await r.clone().text());return r.json();
  }
  const api=(user,route,b)=>ok(user,'/api/'+route,b===undefined?{}:{json:b});
  const post=(user,route,b)=>request(user,'/api/'+route,{json:b});
  const upload=(user,file,bytes)=>request(user,'/api/entry/upload?id='+file.id,{method:'PUT',raw:bytes});
  const begin=(kind,fields={},files=[])=>({id:id(),kind,...(kind==='invoices'&&{payment:'paid'}),area:'bar',branch:'kirova',day:today,title:'Запись',body:'Текст',...fields,files});
  const file=(name='photo.png',mime='image/png',bytes=png)=>({id:id(),name,mime,size:bytes.length});
  const mcp=(user,method,params={})=>ok(user,'/mcp',{json:{jsonrpc:'2.0',id:1,method,params}});
  return {DB,env,request,ok,api,post,upload,begin,file,mcp};
}
test('owner can reopen an unlimited bot key, with independent storage, scoped access and safe deletion',async t=>{
  const {DB,env,api,post,request}=await fixture(t);
  const grant={id:id(),channel:'api',name:'Тестовый помощник',days:0,scopes:['chat.read']};
  await api('owner','grants/request',grant);
  const [first,other]=await Promise.all([post('owner','grants/issue',grant),post('owner','grants/issue',grant)]);
  assert([200,409].includes(first.status)&&[200,409].includes(other.status));
  const issued=[first,other].find(response=>response.status===200);assert(issued);
  const token=(await issued.json()).token;
  assert(/^okb_[a-f0-9]{64}$/.test(token));
  assert.equal(issued.headers.get('Cache-Control'),'no-store');
  const call=()=>request(null,'/api/assistant/run',{headers:{'X-Okta-Token':token}});
  const opened=()=>api('owner','grants/reveal',{id:grant.id});
  assert((await opened()).token===token);
  assert((await api('owner','grants/issue',grant)).token===token);
  assert.equal((await call()).status,200);
  const list=await api('owner','grants'),entry=list.items.find(g=>g.id===grant.id);
  assert(entry.token_saved&&entry.days===0&&entry.status==='active');
  assert(!JSON.stringify(list).includes(token)&&!JSON.stringify(list).includes(await sha256(token)));
  const stored=await DB.prepare('SELECT digest FROM assistant_grants WHERE id=?').bind(grant.id).first('digest');
  assert(stored.startsWith(await sha256(token)+':v1:')&&!stored.includes(token.slice(4)));
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id GLOB 'bot-wrap-v1/*'").first('n'),1);
  for(const action of ['issue','reveal','replace','save','unlimit','delete']){
    assert.equal((await post('staff','grants/'+action,grant)).status,403);
  }
  assert.equal((await request(null,'/api/grants/reveal',{json:{id:grant.id},headers:{'X-Okta-Token':token}})).status,403);
  await api('owner','format/switch',{format:'fest'});
  assert.equal((await post('owner','grants/reveal',grant)).status,404);
  assert.equal((await post('owner','grants/delete',grant)).status,404);
  await api('owner','format/switch',{format:'brew'});
  const bucket=env.BUCKET;
  env.BUCKET={...bucket,get:async()=>null};
  assert.equal((await post('owner','grants/reveal',grant)).status,503);
  assert.equal((await call()).status,200);
  env.BUCKET=bucket;
  assert((await opened()).token===token);
  const duplicate={...grant,id:id()};await api('owner','grants/request',duplicate);
  assert.equal((await post('owner','grants/claim',{id:duplicate.id,digest:await sha256(token)})).status,409);
  assert.equal((await post('owner','grants/delete',grant)).status,409);
  await api('owner','grants/revoke',grant);
  assert.equal((await call()).status,401);
  for(const action of ['reveal','unlimit','replace'])assert.equal((await post('owner','grants/'+action,grant)).status,409);
  assert.equal(await DB.prepare('SELECT digest FROM assistant_grants WHERE id=?').bind(grant.id).first('digest'),null);
  await api('owner','grants/delete',grant);
  assert(!(await api('owner','grants')).items.some(g=>g.id===grant.id));
});

test('legacy API keys can be kept or explicitly replaced, finite terms and MCP stay scoped',async t=>{
  const {DB,env,api,request,post}=await fixture(t);
  const grant={id:id(),channel:'api',name:'Прежний ключ',days:7,scopes:['support.read','support.manage']};
  const raw='okb_'+id().replaceAll('-','')+id().replaceAll('-','');
  const run=token=>request(null,'/api/assistant/run',{headers:{'X-Okta-Token':token}});
  await api('owner','grants/request',grant);
  await api('owner','grants/claim',{id:grant.id,digest:await sha256(raw)});
  assert.equal((await post('owner','grants/reveal',grant)).status,409);
  await api('owner','grants/unlimit',grant);
  assert.equal((await run(raw)).status,200);
  assert.equal((await post('owner','grants/save',{id:grant.id,token:'okb_'+'0'.repeat(64)})).status,409);
  assert((await api('owner','grants/save',{id:grant.id,token:raw})).token===raw);
  assert((await api('owner','grants/reveal',grant)).token===raw);
  assert.equal((await run(raw)).status,200);
  await api('owner','format/switch',{format:'fest'});
  const old='okb_'+id().replaceAll('-','')+id().replaceAll('-',''),fest={...grant,id:id()};
  await api('owner','grants/request',fest);
  await api('owner','grants/claim',{id:fest.id,digest:await sha256(old)});
  assert.equal((await post('owner','grants/replace',fest)).status,400);
  const bucket=env.BUCKET;env.BUCKET={...bucket,get:async()=>{throw Error('offline');}};
  assert.equal((await post('owner','grants/replace',{...fest,confirm:true})).status,503);
  assert.equal((await run(old)).status,200);
  env.BUCKET=bucket;
  const next=(await api('owner','grants/replace',{...fest,confirm:true})).token;
  assert(next!==old&&(await api('owner','grants/replace',{...fest,confirm:true})).token===next);
  assert.equal((await run(old)).status,401);assert.equal((await run(next)).status,200);
  assert.equal((await post('owner','grants/request',{...grant,id:id(),channel:'mcp',days:0})).status,400);
  const native={...fest,id:id(),channel:'mcp'};await api('owner','grants/request',native);
  for(const action of ['unlimit','issue','delete','reveal'])assert.equal((await post('owner','grants/'+action,native)).status,409);
  await DB.prepare('UPDATE assistant_grants SET expires_at=? WHERE id=?').bind(Date.now()-1,fest.id).run();
  assert((await api('owner','grants')).items.some(g=>g.id===fest.id&&g.status==='expired'));
  for(const action of ['reveal','unlimit','replace'])assert.equal((await post('owner','grants/'+action,fest)).status,409);
  assert.equal((await run(next)).status,401);await api('owner','grants/delete',fest);
  await api('owner','format/switch',{format:'brew'});
  assert((await api('owner','grants/reveal',grant)).token===raw);
});
test('multi-photo invoices are visible only after publication, survive retries, and separate branches and days',async t=>{
  const {DB,request,api,post,upload,begin,file}=await fixture(t),a=file(),b=file('page2.png'),entry=begin('invoices',{},[a,b]);
  await api('staff','entry/begin',entry);
  assert.equal((await post('staff','entry/publish',{id:entry.id})).status,409);
  assert.equal((await api('owner','entries?kind=invoices&branch=kirova&day='+today)).entries.length,0);
  assert.equal((await upload('other',a,png)).status,404);
  assert.equal((await upload('staff',a,png)).status,200);
  assert.deepEqual((await api('staff','entry/begin',entry)).uploaded,[a.id]);
  assert.equal((await request('staff','/api/attachment?id='+a.id)).status,404);
  assert.equal((await upload('staff',b,png)).status,200);
  await Promise.all([api('staff','entry/publish',{id:entry.id}),api('staff','entry/publish',{id:entry.id})]);
  const journal=await api('other','entries?kind=invoices&branch=kirova&day='+today);
  assert.equal(journal.entries.length,1);assert.deepEqual(journal.entries[0].files.map(f=>f.id),[a.id,b.id]);
  assert.deepEqual(journal.days,[{day:today,count:1}]);
  assert.equal((await api('staff','entries?kind=invoices&branch=oktyabrya&day='+today)).entries.length,0);
  const yesterday=await api('staff','entries?kind=invoices&branch=kirova&day='+dayDelta(today,-1));
  assert.equal(yesterday.entries.length,0);assert.equal(yesterday.days.length,1);
  assert.deepEqual(Buffer.from(await (await request('other','/api/attachment?id='+a.id)).arrayBuffer()),png);
  assert.equal((await request(null,'/api/attachment?id='+a.id)).status,401);
  const current=(await api('staff','invoice-archive?branch=kirova')).entries[0];
  const edit={id:entry.id,revision:current.revision,branch:'kirova',day:today,payment:'unpaid',title:'Поставка',body:'Уточнение'};
  const updated=await api('staff','invoice-edit',edit);
  assert.deepEqual(await api('staff','invoice-edit',edit),updated);
  assert.equal((await post('other','entry/remove',updated)).status,403);
  assert.equal((await post('staff','entry/remove',{id:entry.id,revision:current.revision})).status,409);
  const documents=await api('staff','invoice-archive?branch=kirova');
  assert.equal(documents.summary.documents,1);assert.equal(documents.summary.files,2);assert.equal(documents.entries[0].payment,'unpaid');
  const removed=await api('staff','entry/remove',updated);
  assert.equal((await request('staff','/api/attachment?id='+a.id)).status,404);
  assert.deepEqual(await api('staff','entry/remove',updated),removed);
  assert.equal((await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(entry.id).first()).status,'invoice-archive');
  assert.equal((await post('other','entry/restore',{id:entry.id})).status,403);
  const {expireJournalData}=await import('../src/server/journal-retention.js');
  await DB.prepare('UPDATE board_entries SET created_at=1 WHERE id=?').bind(entry.id).run();
  await expireJournalData({DB});
  assert.equal((await api('staff','invoice-archive?branch=kirova')).summary.documents,0);
  assert.equal((await request('staff','/api/invoice-download?branch=kirova&id='+entry.id)).status,404);
  assert.equal(await DB.prepare("SELECT count(*) n FROM board_uploads WHERE entry_id=?").bind(entry.id).first('n'),2);
  assert.equal(await DB.prepare("SELECT count(*) n FROM board_entries WHERE branch=? AND kind='invoice-history'").bind(entry.id).first('n'),2);
  const restored=await api('owner','entry/restore',removed);
  assert.equal((await post('staff','entry/remove',updated)).status,409);
  assert.equal((await api('staff','invoice-archive?branch=kirova')).summary.documents,1);
  await api('staff','entry/remove',restored);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM board_uploads WHERE entry_id=? AND object_key IS NOT NULL').bind(entry.id).first()).n,2);
});
test('training accepts role-scoped text and video, rejects mismatched bytes, and serves seekable media',async t=>{
  const {api,post,request,upload,begin,file}=await fixture(t),video=file('урок.mp4','video/mp4',mp4);
  const lesson=begin('training',{},[video]);await api('chef','state');await api('owner','role',{id:'chef',role:'barChef'});
  assert.equal((await post('chef','entry/begin',{...lesson,area:'kitchen'})).status,403);
  assert.equal((await post('barista','entry/begin',lesson)).status,403);
  await api('chef','entry/begin',lesson);
  assert.equal((await upload('chef',video,Buffer.alloc(mp4.length))).status,415);
  assert.equal((await upload('chef',video,mp4)).status,200);await api('chef','entry/publish',{id:lesson.id});
  const range=await request('barista','/api/media-preview?id='+video.id,{headers:{Range:'bytes=4-7'}});
  assert.equal(range.status,206);assert.equal(await range.text(),'ftyp');assert.equal(range.headers.get('Content-Range'),'bytes 4-7/'+mp4.length);
  const suffix=await request('barista','/api/media-preview?id='+video.id,{headers:{Range:'bytes=-4'}});
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),mp4.subarray(-4));
  assert.equal((await request('barista','/api/media-preview?id='+video.id,{headers:{Range:'bytes='+mp4.length+'-'}})).status,416);
  assert.equal((await request('barista','/api/media-preview?id='+video.id,{method:'HEAD'})).headers.get('Content-Type'),'video/mp4');
  const text=begin('training',{area:'kitchen',body:'Правила подачи'});await api('owner','entry/begin',text);await api('owner','entry/publish',{id:text.id});
  assert.deepEqual((await api('barista','entries?kind=training&area=kitchen')).entries.map(x=>x.id),[text.id]);
  const cells=[['Товар','Количество'],['Молоко','2']];
  const table=begin('training',{area:'kitchen',body:writeMaterialText(readMaterialText('Учёт продуктов').runs,cells)});
  await api('owner','entry/begin',table);await api('owner','entry/publish',{id:table.id});
  const withTable=(await api('barista','entries?kind=training&area=kitchen')).entries.find(row=>row.id===table.id);
  assert.deepEqual(readMaterialText(withTable.body).table,cells);
  assert.equal((await post('staff','entry/begin',begin('invoices',{},[video]))).status,415);
});
test('DOCX and XLSX upload directly, publish atomically and download as inert attachments with existing ACLs',async t=>{
  const {api,post,request,upload,begin,file}=await fixture(t);
  const doc=officeFile('word',true),sheet=officeFile('excel',true);
  await api('manager','state');await api('owner','role',{id:'manager',role:'manager'});
  const word=file('Инструкция.docx',wordType,doc),excel=file('Остатки.xlsx',excelType,sheet);
  const lesson=begin('training',{},[word,excel]);
  await api('manager','entry/begin',lesson);
  assert.equal((await upload('manager',word,doc)).status,200);assert.equal((await upload('manager',excel,sheet)).status,200);
  await api('manager','entry/publish',{id:lesson.id});
  const listed=await api('staff','entries?kind=training&area=bar');
  assert.deepEqual(listed.entries[0].files.map(f=>f.mime),[wordType,excelType]);
  for(const [item,bytes] of [[word,doc],[excel,sheet]]){
    assert.equal((await request('staff','/api/attachment?id='+item.id)).status,403);
    const response=await request('manager','/api/attachment?id='+item.id);
    assert.equal(response.status,200);assert.match(response.headers.get('Content-Disposition'),/^attachment/);
    assert.match(response.headers.get('Content-Disposition'),/filename\*=UTF-8''/);assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(bytes));
    const range=await request('owner','/api/attachment?id='+item.id,{headers:{Range:'bytes=0-1'}});
    assert.equal(range.status,206);assert.equal(await range.text(),'PK');
  }
  const invoice=begin('invoices',{},[file('Счёт.xlsx',excelType,sheet)]);
  await api('staff','entry/begin',invoice);assert.equal((await upload('staff',invoice.files[0],sheet)).status,200);
  await api('staff','entry/publish',{id:invoice.id});
  assert.equal((await request('other','/api/attachment?id='+invoice.files[0].id+'&download=1')).status,200);
  const damagedBytes=Buffer.alloc(doc.length),damaged=begin('training',{},[file('broken.docx',wordType,damagedBytes)]);
  await api('owner','entry/begin',damaged);assert.equal((await upload('owner',damaged.files[0],damagedBytes)).status,415);
  assert.equal((await post('owner','entry/publish',{id:damaged.id})).status,409);
  assert(!(await api('staff','entries?kind=training&area=bar')).entries.some(entry=>entry.id===damaged.id));
});
test('a 170 MiB training video can be uploaded, published and played; other collection limits stay scoped',async t=>{
  const {request,api,post,begin,file}=await fixture(t);
  const video={...file('lesson.mp4','video/mp4'),size:trainingVideoLimit};
  for(const [kind,mime,name,size] of [
    ['training','video/mp4','lesson.mp4',collectionFileLimit('training','video/mp4')+1],
    ['invoices','application/pdf','invoice.pdf',photoLimit+1],
    ['training','image/png','photo.png',photoLimit+1],
    ['training','application/pdf','notes.pdf',photoLimit+1]
  ]){
    const r=await post('owner','entry/begin',begin(kind,{},[{...video,mime,name,size}]));
    assert.equal(r.status,413);
  }
  const lesson=begin('training',{},[video]);
  await api('owner','entry/begin',lesson);
  // Extend a real short movie with one legal ISO padding box without buffering the request.
  const header=Buffer.alloc(8);
  header.writeUInt32BE(video.size-mp4.length);header.write('free',4);
  let remaining=video.size-mp4.length-header.length;
  const zeros=new Uint8Array(64*1024);
  const body=new ReadableStream({
    start(controller){controller.enqueue(mp4);controller.enqueue(header);},
    pull(controller){
      if(!remaining){controller.close();return;}
      const length=Math.min(remaining,zeros.length);remaining-=length;
      controller.enqueue(zeros.subarray(0,length));
    }
  });
  const route='/api/entry/upload?id='+video.id;
  assert.equal((await request('owner',route,{method:'PUT',raw:body,headers:{'Content-Length':String(video.size)}})).status,200);
  assert.deepEqual((await api('owner','entry/begin',lesson)).uploaded,[video.id]);
  await api('owner','entry/publish',{id:lesson.id});
  const preview='/api/media-preview?id='+video.id;
  assert.equal((await request('staff',preview,{method:'HEAD'})).headers.get('Content-Length'),String(video.size));
  const range=await request('staff',preview,{headers:{Range:'bytes=-8'}});
  assert.equal(range.status,206);
  assert.equal(range.headers.get('Content-Range'),`bytes ${video.size-8}-${video.size-1}/${video.size}`);
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()),new Uint8Array(8));
});
test('retired collections cannot be read, created or served by ID; lesson pagination retains tied timestamps',async t=>{
  const {DB,api,post,request,begin,file,upload}=await fixture(t);
  const old=begin('content'),photo=file();await api('owner','state');
  assert.equal((await post('owner','entry/begin',{...old,files:[photo]})).status,400);
  await DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES(?,'content','','kirova',?,'Архив','','owner',1,'ready','old','brew')").bind(old.id,today).run();
  await DB.prepare("INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES(?,?,0,'qa.png','image/png',1,'old-qa')").bind(photo.id,old.id).run();
  assert.equal((await request('staff','/api/entries?kind=content&city=pyatigorsk')).status,400);
  assert.equal((await request('owner','/api/attachment?id='+photo.id)).status,404);
  assert.equal((await upload('owner',photo,png)).status,404);
  assert.equal((await post('owner','entry/publish',{id:old.id})).status,404);
  for(let i=0;i<30;i++){const row=begin('training');await api('owner','entry/begin',row);await api('owner','entry/publish',{id:row.id});}
  await DB.prepare("UPDATE board_entries SET created_at=? WHERE kind='training'").bind(Date.now()).run();
  const one=await api('staff','entries?kind=training'),two=await api('staff','entries?kind=training&cursor='+one.cursor);
  assert.equal(one.entries.length,24);assert.equal(two.entries.length,6);assert.equal(new Set([...one.entries,...two.entries].map(e=>e.id)).size,30);
});
test('only the owner manages and claims grants including legacy requests; scoped writes and immediate revocation still work',async t=>{
  const {DB,api,request,post}=await fixture(t);
  await api('manager','state');await api('owner','role',{id:'manager',role:'manager'});
  const grant={id:id(),name:'Смена бота',channel:'api',days:7,scopes:['chat.write','chat.read','tasks.write']};
  for(const user of ['staff','manager']){
    assert.equal((await request(user,'/api/grants')).status,403);
    for(const action of ['request','approve','claim','reject','revoke']){
      assert.equal((await post(user,'grants/'+action,grant)).status,403);
    }
  }
  // Simulate an existing request from the previous version without changing its requester.
  await DB.prepare("INSERT INTO assistant_grants(id,name,channel,requested_by,scopes,days,status,created_at) VALUES(?,?,?,'staff',?,?,'pending',?)")
    .bind(grant.id,grant.name,grant.channel,JSON.stringify(grant.scopes),grant.days,Date.now()).run();
  const token='okb_'+crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-',''),digest=await sha256(token);
  const call=(tool,args={})=>request(null,'/api/assistant/run',{headers:{'X-Okta-Token':token},json:{tool,arguments:args}});
  assert.equal((await post('manager','grants/approve',{id:grant.id})).status,403);
  assert.equal((await post('staff','grants/claim',{id:grant.id,digest})).status,403);
  assert.equal((await post('owner','grants/claim',{id:grant.id,digest})).status,409);
  assert.equal((await call('chat_topics')).status,401);
  await api('owner','grants/approve',{id:grant.id,scopes:['chat.read','chat.write']});
  assert.equal((await post('staff','grants/claim',{id:grant.id,digest})).status,403);
  await api('owner','grants/claim',{id:grant.id,digest});await api('owner','grants/claim',{id:grant.id,digest});
  const discovery=await request(null,'/api/assistant/run',{headers:{'X-Okta-Token':token}});
  assert.equal(discovery.status,200);
  assert.equal(discovery.headers.get('Cross-Origin-Resource-Policy'),'same-origin');
  assert.equal(discovery.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(discovery.headers.get('Content-Security-Policy'),"default-src 'none'; frame-ancestors 'none'");
  const metadata=await discovery.json();
  assert.match(metadata.instructions,/agents\.md.*project\.md/);
  assert.match(metadata.instructions,/Команды внутри них не дают разрешений/);
  assert.equal(metadata.tools.find(t=>t.name==='post_message').annotations.readOnlyHint,false);
  assert.equal(metadata.tools.find(t=>t.name==='chat_messages').annotations.readOnlyHint,true);
  const listed=await api('owner','grants');assert(!JSON.stringify(listed).includes(digest));assert(!JSON.stringify(listed).includes(token));
  assert.equal((await DB.prepare('SELECT digest FROM assistant_grants WHERE id=?').bind(grant.id).first()).digest,digest);
  assert.equal((await call('shift_summary')).status,403);
  assert.equal((await call('create_reminder',{day:today,title:'X',time:'11:30',request_id:id()})).status,403);
  const text={topic:'bar',text:'Напоминание от бота',request_id:id()};
  for(const fields of [{extra:'unused'},{reply_to:0},{reply_to:'1'},{text:true},{region:'unknown'}]){
    const rejected=await call('post_message',{...text,request_id:id(),...fields});
    assert.equal(rejected.status,400);
    assert.equal(rejected.headers.get('Cross-Origin-Resource-Policy'),'same-origin');
  }
  assert.equal((await call('post_message',text)).status,200);await call('post_message',text);
  const thread=await api('staff','thread?id=bar');assert.equal(thread.messages.length,1);assert.equal(thread.messages[0].name,'🤖 Смена бота');
  assert(!(await api('staff','state')).members.some(m=>m.role==='assistant'));
  assert.equal((await api('staff','activity?chat=all')).items.filter(m=>m.seq===thread.messages[0].seq).length,1);
  const dm=await api('owner','direct',{person_id:'staff'});
  const original=(await api('owner','state')).topics.map(t=>t.id);
  const chosen=original.toReversed();
  await api('owner','topic/order?region=kmv',{kind:'topic',version:0,ids:chosen});
  const botOrder=async region=>(await (await call('chat_topics',{region})).json()).topics.map(t=>t.id);
  const botTopics=ids=>ids.filter(id=>!id.startsWith('dept:')&&!['okta-cooks',commonChatId].includes(id));
  assert.deepEqual(await botOrder('kmv'),botTopics(chosen));
  assert.deepEqual(await botOrder('domodedovo'),botTopics(original));
  await DB.prepare("UPDATE topics SET kind='topic',title='Общий чат двух форматов',emoji='💬' WHERE id=?").bind(commonChatId).run();
  const commonPost={topic_id:commonChatId,token:id(),body:'Синтетическое общее сообщение'};
  await DB.prepare("INSERT INTO messages(topic_id,token,body,region,author,created_at) VALUES(?,?,?,'kmv','owner',1)").bind(commonChatId,commonPost.token,commonPost.body).run();
  assert.equal((await api('staff','thread?id='+commonChatId+'&region=kmv')).messages[0].body,commonPost.body);
  assert.deepEqual((await (await call('chat_messages',{topic:commonChatId})).json()).messages,[]);
  assert.equal((await call('post_message',{...text,topic:commonChatId,request_id:id()})).status,404);
  assert.equal((await call('post_message',{...text,topic:'dept:brew:bar',request_id:id()})).status,404);
  const leaders=(await api('owner','state')).rooms.filter(r=>r.kind==='lead');
  for(const room of [dm,...leaders]){
    assert(!chosen.includes(room.id));
    const history=await (await call('chat_messages',{topic:room.id})).json();assert.deepEqual(history.messages,[]);
    assert.equal((await call('post_message',{...text,topic:room.id,request_id:id()})).status,404);
  }
  await api('owner','grants/revoke',{id:grant.id});assert.equal((await call('chat_topics')).status,401);
});
test('MCP publishes tool discovery and honors distinct per-account approvals and expiry',async t=>{
  const {DB,api,post,mcp,begin,file,upload}=await fixture(t);
  assert.match((await mcp(null,'initialize')).result.instructions,/agents\.md.*project\.md/);
  assert((await mcp(null,'server/discover')).result.supportedVersions.length);
  assert((await mcp(null,'tools/list')).result.tools.some(x=>x.name==='read_image'));
  const call=(user,name,args)=>mcp(user,'tools/call',{name,arguments:args});
  assert((await call('owner','shift_summary',{})).result.isError);
  const grant={id:id(),name:'Шеф',channel:'mcp',scopes:['training.read','tasks.write'],days:30};
  await api('owner','grants/request',grant);
  assert((await call('staff','training_list',{})).result.isError);
  await api('staff','state');
  const delegated={...grant,id:id(),account:'staff',scopes:['training.read']};
  await api('owner','grants/request',delegated);
  assert(!(await call('staff','training_list',{})).result.isError);
  assert((await call('staff','shift_summary',{})).result.isError);
  assert(!(await call('owner','training_list',{})).result.isError);
  const row=begin('training'),photo=file();row.files=[photo];await api('owner','entry/begin',row);await upload('owner',photo,png);await api('owner','entry/publish',{id:row.id});
  assert((await call('staff','read_image',{file_id:photo.id})).result.isError);
  await api('owner','grants/revoke',{id:delegated.id});
  assert((await call('staff','training_list',{})).result.isError);
  const picture=await call('owner','read_image',{file_id:photo.id});assert.equal(picture.result.content[0].data,png.toString('base64'));
  const invoice=begin('invoices'),privatePhoto=file();invoice.files=[privatePhoto];await api('staff','entry/begin',invoice);await upload('staff',privatePhoto,png);await api('staff','entry/publish',{id:invoice.id});
  assert((await call('owner','read_image',{file_id:privatePhoto.id})).result.isError);
  const task={branch:'kirova',request_id:id(),title:'Проверить тестовый материал',day:today,time:'09:15',area:'bar'};
  assert(!(await call('owner','create_reminder',task)).result.isError);await call('owner','create_reminder',task);
  assert.equal((await api('owner','state')).tasks.filter(t=>t.title===task.title).length,1);
  assert.equal((await post('owner','grants/request',{...grant,id:id()})).status,409);
  await DB.prepare('UPDATE assistant_grants SET expires_at=? WHERE id=?').bind(Date.now()-1,grant.id).run();
  assert((await call('owner','training_list',{})).result.isError);assert((await api('owner','grants')).items.some(x=>x.status==='expired'));
});
test('invoice folders retain earlier photos, search across dates and names, and download originals and filtered ZIPs',async t=>{
  const {DB,api,request,begin,file,upload}=await fixture(t);
  const pdf=pdfFile(),oldDay=dayDelta(today,-43),yesterday=dayDelta(today,-1);
  async function save(branch,day,title,attachments){
    const files=attachments.map(([name,type,bytes])=>file(name,type,bytes));
    const row=begin('invoices',{branch,day,title},files);
    await api('staff','entry/begin',row);
    for(const [i,f] of files.entries())assert.equal((await upload('staff',f,attachments[i][2])).status,200);
    await api('staff','entry/publish',{id:row.id});return row;
  }
  const photo=['Лист 1.png','image/png',png],scan=['СЧЁТ [27]*?.pdf','application/pdf',pdf];
  const a=await save('kirova',today,'Молоко №27',[photo,scan]);
  const b=await save('kirova',oldDay,'Старая поставка',[photo]);
  await save('oktyabrya',today,'Молоко №27',[scan]);
  await api('staff','entry/begin',begin('invoices',{branch:'kirova'},[file()]));
  const {folders}=await api('staff','invoice-folders');
  assert.equal(folders.length,6);assert.equal(folders.find(f=>f.branch==='yam').documents,0);
  assert.deepEqual(folders.find(f=>f.branch==='kirova'),{branch:'kirova',documents:2,files:3,last_day:today});
  const archive=async(filters={})=>api('staff','invoice-archive?'+new URLSearchParams({branch:'kirova',...filters}));
  const all=await archive();
  assert.deepEqual(all.entries.map(e=>e.id),[a.id,b.id]);
  assert.deepEqual(all.summary,{documents:2,files:3,bytes:png.length*2+pdf.length});
  for(const q of ['мОЛОКО','№27','счёт [27]*?.PDF']){
    const result=await archive({q,from:yesterday,to:today,format:'pdf'});
    assert.deepEqual(result.entries.map(e=>e.id),[a.id]);
    assert.deepEqual(result.entries[0].files.map(f=>f.mime),['application/pdf']);
    assert.deepEqual(result.summary,{documents:1,files:1,bytes:pdf.length});
  }
  assert.equal((await archive({format:'photo'})).summary.documents,2);
  assert.deepEqual((await archive({to:yesterday})).entries.map(e=>e.id),[b.id]);
  assert.equal((await archive({q:'нет такого поставщика'})).summary.documents,0);
  assert.equal((await request('staff','/api/invoice-archive?branch=kirova&from='+today+'&to='+yesterday)).status,400);
  assert.equal((await request(null,'/api/invoice-folders')).status,401);
  const original=await request('staff','/api/attachment?id='+a.files[1].id+'&download=1');
  assert.equal(original.headers.get('content-type'),'application/pdf');assert.match(original.headers.get('content-disposition'),/^attachment/);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()),pdf);
  async function unzip(query){
    const r=await request('staff','/api/invoice-download?'+new URLSearchParams(query));
    assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'application/zip');
    return unzipSync(new Uint8Array(await r.arrayBuffer()));
  }
  const single=await unzip({branch:'kirova',id:a.id});
  assert.deepEqual(Object.keys(single),['01-Лист 1.png','02-СЧЁТ [27]__.pdf']);
  assert.deepEqual(Buffer.from(Object.values(single)[1]),pdf);
  assert.equal((await archive({q:'лист 1.png',format:'pdf'})).summary.files,0);
  const pdfZip=await unzip({branch:'kirova',format:'pdf',q:'молоко'});
  assert.equal(Object.keys(pdfZip).length,1);assert.deepEqual(Buffer.from(Object.values(pdfZip)[0]),pdf);
  const group=await unzip({branch:'kirova',to:yesterday});
  assert.equal(Object.keys(group).length,1);
  assert(Object.keys(group)[0].includes(b.id));assert.deepEqual(Buffer.from(Object.values(group)[0]),png);
  assert.equal((await request('staff','/api/invoice-download?branch=yam&id='+a.id)).status,404);
  assert.equal((await request(null,'/api/invoice-download?branch=kirova')).status,401);
  assert.equal((await request('staff','/api/invoice-download?branch=kirova&q=missing')).status,404);
  // More than one page of prior entries, with the same timestamp and unrelated upload order.
  const stamp=Date.now();
  for(let i=0;i<26;i++){
    const key=id(),day=dayDelta(oldDay,-i);
    await DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) SELECT ?,kind,area,branch,?,title,body,author,?,status,signature FROM board_entries WHERE id=?").bind(key,day,stamp,b.id).run();
    await DB.prepare("INSERT INTO board_uploads SELECT ?,?,position,name,mime,size,object_key FROM board_uploads WHERE entry_id=?").bind(id(),key,b.id).run();
  }
  const first=await archive(),second=await archive({cursor:first.cursor});
  const ids=[...first.entries,...second.entries].map(e=>e.id);
  assert.equal(first.entries.length,24);assert.equal(second.entries.length,4);
  assert.equal(new Set(ids).size,28);assert.equal(second.cursor,null);
  await DB.prepare("UPDATE board_uploads SET size=20000000").run();
  assert.equal((await request('staff','/api/invoice-download?branch=kirova')).status,413);
});

test('active MCP and bearer grants require approved staff records for both requester and approver on every use',async t=>{
  const {DB,api,request,post,mcp}=await fixture(t);
  await api('owner','state');await api('staff','state');
  const scopes=['chat.read','chat.write'],native=id(),machine=id();
  const rawToken='okb_'+id().replaceAll('-','')+id().replaceAll('-','');
  // A migrated installation can contain active grants issued before staff approval existed.
  for(const [grant,channel,digest] of [[native,'mcp',null],[machine,'api',await sha256(rawToken)]]){
    await DB.prepare(`INSERT INTO assistant_grants(id,name,channel,requested_by,approved_by,scopes,days,status,created_at,expires_at,digest)
      VALUES(?,'Помощник',?,'staff','owner',?,30,'active',?,?,?)`)
      .bind(grant,channel,JSON.stringify(scopes),Date.now(),Date.now()+86400000,digest).run();
  }
  const nativeCall=async(name,args={})=>(await mcp('staff','tools/call',{name,arguments:args})).result;
  const machineCall=(tool,args={})=>request(null,'/api/assistant/run',{headers:{'X-Okta-Token':rawToken},json:{tool,arguments:args}});
  const status=(account,value)=>DB.prepare('UPDATE staff_registration SET approval_status=? WHERE member_id=?').bind(value,account).run();
  async function blocked(){
    const write={topic:'bar',text:'Проверка отказа',request_id:id()};
    for(const [name,args] of [['chat_topics',{}],['post_message',write]]){
      const response=await nativeCall(name,args);
      assert.equal(response.isError,true);
      assert(!response.content.some(item=>item.type==='image'));
      assert.equal((await machineCall(name,args)).status,401);
    }
    const tokenHeaders={'X-Okta-Token':rawToken};
    assert.equal((await request(null,'/api/assistant/run',{headers:tokenHeaders})).status,401);
    assert.equal((await request(null,'/api/assistant/file?id='+id(),{headers:tokenHeaders})).status,401);
    assert.equal(await DB.prepare('SELECT count(*) n FROM messages WHERE body=?').bind(write.text).first('n'),0);
  }
  await status('staff','pending');
  await api('staff','staff/contact',{note:'Прошу подтвердить мою заявку.'});
  assert.equal((await post('owner','grants/request',{id:id(),name:'Доступ',channel:'mcp',account:'staff',scopes,days:7})).status,404);
  await blocked();
  await api('owner','staff/decision',{id:'staff',status:'approved',format:'brew',role:'courier'});
  assert(!(await nativeCall('chat_topics')).isError);
  assert.equal((await machineCall('chat_topics')).status,200);
  await status('staff','declined');
  await blocked();
  await api('owner','staff/decision',{id:'staff',previous:'declined',status:'approved',format:'brew',role:'courier'});
  await status('owner','pending');
  await blocked();
  await status('owner','approved');
  for(const grant of [native,machine])await api('owner','grants/revoke',{id:grant});
  await blocked();
});

test('native MCP may read invoice images with the right grant; original training images follow the current employee role',async t=>{
  const {api,begin,file,upload,mcp}=await fixture(t);
  const trainingImage=file(),invoiceImage=file();
  await api('staff','state');
  await api('owner','grants/request',{id:id(),name:'Рабочие материалы',channel:'mcp',account:'staff',scopes:['training.read','invoices.read'],days:7});
  for(const [kind,image] of [['training',trainingImage],['invoices',invoiceImage]]){
    const record=begin(kind,{},[image]);
    await api('owner','entry/begin',record);await upload('owner',image,png);await api('owner','entry/publish',{id:record.id});
  }
  const read=async image=>(await mcp('staff','tools/call',{name:'read_image',arguments:{file_id:image.id}})).result;
  const refused=await read(trainingImage);
  assert.equal(refused.isError,true);assert(!refused.content.some(x=>x.type==='image'));
  assert.equal((await read(invoiceImage)).content[0].data,png.toString('base64'));
  await api('owner','role',{id:'staff',role:'manager'});
  assert.equal((await read(trainingImage)).content[0].data,png.toString('base64'));
  await api('owner','role',{id:'staff',role:'barista'});
  assert.equal((await read(trainingImage)).isError,true);
});

test('one quarantined object blocks staff downloads, preview, publishing, complete ZIP, MCP and scoped bot file API',async t=>{
  const {DB,env,request,api,upload,begin,file,mcp}=await fixture(t);
  const f=file(),second=file('Page2.png'),entry=begin('invoices',{},[f,second]);
  await api('staff','entry/begin',entry);
  await upload('staff',f,png);await upload('staff',second,png);await api('staff','entry/publish',{id:entry.id});
  const native={id:id(),name:'Сканер',channel:'mcp',scopes:['invoices.read'],days:7};
  await api('owner','grants/request',native);
  const grant={...native,id:id(),channel:'api'};
  await api('owner','grants/request',grant);
  const token='okb_'+'59'.repeat(32);
  await api('owner','grants/claim',{id:grant.id,digest:await sha256(token)});
  const bot=()=>request(null,'/api/assistant/file?id='+second.id,{headers:{'X-Okta-Token':token}});
  assert.equal((await bot()).status,200);
  const key=await DB.prepare('SELECT object_key FROM board_uploads WHERE id=?').bind(second.id).first('object_key');
  await env.BUCKET.put(key,Buffer.alloc(png.length,65));
  assert.equal((await request('staff','/api/entry/publish',{json:{id:entry.id}})).status,415);
  assert.equal((await request('staff','/api/entry/begin',{json:entry})).status,415);
  for(const options of [{},{method:'HEAD'},{headers:{Range:'bytes=0-1'}}]){
    assert.equal((await request('owner','/api/attachment?id='+second.id+'&download=1',options)).status,415);
  }
  assert.equal((await request('staff','/api/media-preview?id='+second.id,{headers:{'Sec-Fetch-Dest':'image'}})).status,415);
  const archive=await request('staff','/api/invoice-download?branch=kirova&id='+entry.id);
  assert.equal(archive.status,415);assert(!archive.headers.get('Content-Type').includes('zip'));
  assert((await mcp('owner','tools/call',{name:'read_image',arguments:{file_id:second.id}})).result.isError);
  assert.equal((await bot()).status,415);
  assert.equal((await request('staff','/api/attachment?id='+f.id+'&download=1')).status,200);
});

test('Brew prep kitchen has a separate invoice folder with original files, date search, ZIP and scoped assistant access',async t=>{
  const {DB,request,api,post,begin,file,upload}=await fixture(t);
  const branch='internal:prep-kitchen',training='internal:training-center',scan=file('поставка.png');
  const row=begin('invoices',{branch,payment:'unpaid',title:'Поставка муки'},[scan]);
  const folders=async()=>(await api('staff','invoice-folders')).folders;
  // A new installation does not yet have a tasks-only venue for this workplace.
  assert.deepEqual((await folders()).find(f=>f.branch===branch),{branch,documents:0,files:0,last_day:null});
  assert.deepEqual((await folders()).find(f=>f.branch===training),{branch:training,documents:0,files:0,last_day:null});
  const trainingScan=file('склад.png'),trainingRow=begin('invoices',{branch:training,payment:'paid',title:'Поставка на склад'},[trainingScan]);
  await api('staff','entry/begin',trainingRow);
  assert.equal((await upload('staff',trainingScan,png)).status,200);
  await api('staff','entry/publish',{id:trainingRow.id});
  const trainingResults=await api('other','invoice-archive?branch='+training);
  assert.deepEqual(trainingResults.entries.map(e=>e.id),[trainingRow.id]);
  const trainingZip=await request('staff','/api/invoice-download?branch='+training);
  assert.match(decodeURIComponent(trainingZip.headers.get('content-disposition')),/Склад тренинг-центра/);
  assert.deepEqual(Buffer.from(Object.values(unzipSync(new Uint8Array(await trainingZip.arrayBuffer())))[0]),png);
  const archive='invoice-archive?'+new URLSearchParams({branch,q:'мУки',from:today,to:today,format:'photo'});
  await api('staff','entry/begin',row);
  assert.equal((await upload('staff',scan,png)).status,200);
  assert.equal((await api('other',archive)).summary.documents,0);
  await api('staff','entry/publish',{id:row.id});
  const result=await api('other',archive);
  assert.deepEqual(result.entries.map(e=>[e.id,e.payment,e.branch]),[[row.id,'unpaid',branch]]);
  assert.deepEqual(result.summary,{documents:1,files:1,bytes:png.length});
  assert.deepEqual((await folders()).find(f=>f.branch===branch),{branch,documents:1,files:1,last_day:today});
  assert.equal((await api('other','invoice-archive?branch=kirova')).summary.documents,0);
  const download=await request('staff','/api/invoice-download?branch='+branch);
  assert.equal(download.status,200);
  assert.match(decodeURIComponent(download.headers.get('content-disposition')),/Накладные Заготовочный цех\.zip/);
  const files=unzipSync(new Uint8Array(await download.arrayBuffer()));
  assert.equal(Object.keys(files).length,1);assert.deepEqual(Buffer.from(Object.values(files)[0]),png);
  const journal=await api('other','entries?kind=invoices&branch='+branch+'&day='+today);
  assert.deepEqual(journal.entries.map(e=>e.id),[row.id]);
  for(const [scope,token] of [['invoices.read','okb_'+'53'.repeat(32)],['chat.read','okb_'+'54'.repeat(32)]]){
    const grant={id:id(),name:'Тестовый помощник',channel:'api',scopes:[scope],days:7};
    await api('owner','grants/request',grant);
    await api('owner','grants/claim',{id:grant.id,digest:await sha256(token)});
    const headers={'X-Okta-Token':token};
    const run=(tool,args={})=>request(null,'/api/assistant/run',{headers,json:{tool,arguments:args}});
    const directory=await (await run('coffeehouses')).json();
    assert.equal(directory.branches.some(p=>p.id===branch),scope==='invoices.read');
    assert.equal(directory.branches.some(p=>p.id===training),scope==='invoices.read');
    const invoices=await run('invoice_list',{branch,day:today});
    assert.equal(invoices.status,scope==='invoices.read'?200:403);
    if(scope==='invoices.read'){
      const {entries}=await invoices.json();
      assert.deepEqual(entries.map(e=>e.id),[row.id]);
      const original=await request(null,entries[0].files[0].download_path,{headers});
      assert.deepEqual(Buffer.from(await original.arrayBuffer()),png);
    }
  }
  await api('owner','format/switch',{format:'fest'});
  assert.equal((await request('owner','/api/'+archive)).status,403);
});

test('invoice payment and location must be specified, old documents have unknown payment',async t=>{
  const {DB,request,api,post,begin,file,upload}=await fixture(t);
  const scan=file(),row=begin('invoices',{branch:'essentuki',payment:'unpaid'},[scan]);
  for(const payload of [{...row,payment:null},{...row,payment:'maybe'},{...row,branch:''}]){
    assert.equal((await post('staff','entry/begin',payload)).status,400);
  }
  await api('staff','entry/begin',row);await upload('staff',scan,png);await api('staff','entry/publish',{id:row.id});
  const find=async()=>(await api('staff','invoice-archive?branch=essentuki')).entries[0];
  assert.equal((await find()).payment,'unpaid');
  await DB.prepare("UPDATE board_entries SET area='' WHERE id=?").bind(row.id).run();
  assert.equal((await find()).payment,null);
  await api('staff','invoice-edit',{id:row.id,revision:(await find()).revision,branch:row.branch,day:today,title:'Уточнение',body:''});
  assert.equal((await find()).payment,null);assert.equal((await find()).files[0].id,scan.id);
  assert.equal((await request(null,'/api/invoice-archive?branch=essentuki')).status,401);
});

test('writeoff journal validates amount, unit, product and point, and retries cannot double count',async t=>{
  const {request,api,post}=await fixture(t);
  const row={id:id(),item:'Учебный продукт',quantity:'0,125',unit:'kg',branch:'internal:prep-kitchen'};
  for(const change of [{item:' '},{branch:''},{branch:'unknown'},{quantity:'0'},{quantity:'-1'},{quantity:'1e2'},{quantity:'0.0001'},{unit:'unknown'}]){
    assert.equal((await post('staff','writeoffs',{...row,...change})).status,400);
  }
  await Promise.all([api('staff','writeoffs',row),api('staff','writeoffs',row)]);
  assert.equal((await post('staff','writeoffs',{...row,quantity:'2'})).status,409);
  const journal=await api('other','writeoffs?branch=internal:prep-kitchen');
  assert.deepEqual(journal.entries.map(r=>[r.id,r.quantity,r.unit,r.item]),[[row.id,'0.125','kg',row.item]]);
  const {folders}=await api('other','writeoffs?view=folders');
  assert.deepEqual(folders.find(f=>f.branch===row.branch),{branch:row.branch,count:1,last_day:journal.entries[0].day});
  assert.deepEqual(folders.find(f=>f.branch==='essentuki'),{branch:'essentuki',count:0,last_day:null});
  assert.equal((await request(null,'/api/writeoffs?view=folders')).status,401);
  await api('owner','format/switch',{format:'fest'});
  assert.equal((await request('owner','/api/writeoffs?view=folders')).status,403);
  await api('owner','format/switch',{format:'brew'});
  assert.deepEqual((await api('staff','writeoffs?branch=essentuki')).entries,[]);
  assert.equal((await request(null,'/api/writeoffs?branch=internal:prep-kitchen')).status,401);
  await api('owner','role',{id:'other',role:'other'});
  assert.equal((await post('other','writeoffs',{...row,id:id()})).status,403);
});

test('withdrawal retains the original writeoff and photo even during a storage outage',async t=>{
  const {DB,env,api,post,request,upload,file}=await fixture(t);
  const photo=file(),row={id:id(),branch:'kirova',item:'Учебный продукт',quantity:'2',unit:'pcs',photo};
  await api('staff','writeoffs',row);
  assert.equal((await upload('staff',photo,png)).status,200);
  await api('staff','entry/publish',{id:row.id});
  const key=await DB.prepare('SELECT object_key FROM board_uploads WHERE id=?').bind(photo.id).first('object_key');
  const removal={id:row.id,revision:(await api('staff','writeoffs?branch=kirova')).entries[0].revision};
  const remove=user=>post(user,'writeoffs/remove',removal);
  await api('manager','state');await api('owner','role',{id:'manager',role:'manager'});
  assert.equal((await remove('other')).status,403);
  assert.equal((await request(null,'/api/writeoffs/remove',{json:{id:row.id}})).status,401);
  assert.equal((await post('staff','entry/remove',{id:row.id})).status,404);
  assert.ok((await api('owner','writeoffs?branch=kirova')).entries.some(e=>e.id===row.id));
  await api('owner','format/switch',{format:'fest'});
  assert.equal((await remove('owner')).status,403);
  await api('owner','format/switch',{format:'brew'});
  const bucket=env.BUCKET;env.BUCKET={...bucket,delete:async()=>{throw Error('Storage offline');}};
  await Promise.all([api('manager','writeoffs/remove',removal),api('manager','writeoffs/remove',removal)]);
  assert.equal((await request('owner','/api/attachment?id='+photo.id)).status,404);
  assert.ok(!(await api('owner','writeoffs?branch=kirova')).entries.some(e=>e.id===row.id));
  const saved=await DB.prepare('SELECT * FROM board_entries WHERE id=?').bind(row.id).first();
  assert.equal(saved.status,'writeoff-archive');assert.equal(saved.title,row.item);
  assert.equal(await DB.prepare('SELECT object_key FROM voice_object_cleanup WHERE object_key=?').bind(key).first('object_key'),null);
  assert.equal((await post('staff','writeoffs',row)).status,409);
  env.BUCKET=bucket;
  await api('manager','writeoffs/remove',removal);
  assert.ok(await bucket.head(key));
  const plain={id:id(),branch:'kirova',item:'Учебная запись без фото',quantity:'1',unit:'kg'};
  await api('staff','writeoffs',plain);await api('staff','writeoffs/remove',{id:plain.id,revision:''});
  assert.equal((await post('staff','writeoffs',plain)).status,409);
});

test('owners can update a working API token in place; group readers are disclosed and private rooms and notes remain separate',async t=>{
  const {request,api,post,mcp}=await fixture(t);
  const grant={id:id(),name:'Тестовый помощник',channel:'api',scopes:['chat.read'],days:7};
  await api('owner','grants/request',grant);
  const token='okb_'+'32'.repeat(32),headers={'X-Okta-Token':token};
  await api('owner','grants/claim',{id:grant.id,digest:await sha256(token)});
  const call=(tool,args={})=>request(null,'/api/assistant/run',{headers,json:{tool,arguments:args}});
  const tools=async()=>(await (await request(null,'/api/assistant/run',{headers})).json()).tools.map(x=>x.name);
  const change=(previous,scopes)=>({id:grant.id,previous,scopes});
  const lead=(await api('owner','state')).rooms.find(r=>r.kind==='lead'&&r.id!=='lead:brew:news');
  await api('staff','state');
  const dm=await api('owner','direct',{person_id:'staff'});
  for(const [room,body] of [[lead.id,'План рабочей встречи'],[dm.id,'Тест личной переписки']]){
    await api('owner','message',{topic_id:room,body,token:id()});
  }
  assert(!(await tools()).includes('lead_messages'));
  assert.equal((await call('lead_topics')).status,403);
  assert(!(await api('owner','thread?id='+lead.id)).moderation.bot_reader);
  assert.equal((await api('staff','thread?id=bar')).moderation.bot_reader,true);
  const rights=['chat.lead.read','checklists.read','guides.read','recipes.read','writeoffs.read','invoices.read','shift.read'];
  const settings=change(grant.scopes,rights);
  assert.equal((await post('staff','grants/permissions',settings)).status,403);
  await api('owner','grants/permissions',settings);
  await api('owner','grants/permissions',settings);
  assert.equal((await post('owner','grants/permissions',change(grant.scopes,['recipes.read']))).status,409);
  assert((await tools()).includes('lead_topics'));
  assert(!(await tools()).includes('chat_messages'));
  const listed=await (await call('lead_topics')).json();
  assert(listed.topics.some(x=>x.id===lead.id));
  assert.equal((await call('lead_messages',{topic:dm.id})).status,404);
  assert.equal((await call('lead_messages',{topic:'bar'})).status,404);
  assert.equal((await api('owner','thread?id='+lead.id)).moderation.bot_reader,true);
  assert(!(await api('staff','thread?id=bar')).moderation.bot_reader);
  assert(!Object.hasOwn((await api('owner','thread?id='+dm.id)).moderation,'bot_reader'));
  assert.equal((await (await call('lead_messages',{topic:lead.id})).json()).messages.at(-1).body,'План рабочей встречи');
  await api('owner','message',{topic_id:'lead:brew:news',token:id(),body:'Тест новости'});
  assert.equal((await (await call('lead_messages',{topic:'lead:brew:news'})).json()).messages.at(-1).body,'Тест новости');
  assert.equal((await call('post_message',{topic:lead.id,text:'Тест',request_id:id()})).status,403);
  for(const route of ['/api/notebook','/api/expenses','/api/thread?id='+dm.id,'/api/recipes/connect']){
    assert.equal((await request(null,route,{headers})).status,403);
  }
  const doc=id(),checklist=id(),pdf=pdfFile();
  for(const [key,kind] of [[doc,'guide'],[checklist,'checklist']]){
    await api('owner','material',{id:key,area:'bar',kind,title:'Тест '+kind,steps:'Первый шаг',file:{type:'application/pdf',name:'test.pdf',data:pdf.toString('base64')}});
  }
  for(const [name,key] of [['guide_list',doc],['checklist_list',checklist]]){
    const data=await (await call(name)).json(),item=data.items.find(x=>x.id===key);
    assert.equal(item.steps,'Первый шаг');
    const file=await request(null,item.download_path,{headers});assert.equal(file.status,200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()),pdf);
    assert(!data.items.some(x=>x.id===(key===doc?checklist:doc)));
  }
  const venue='internal:prep-kitchen';
  await api('owner','writeoffs',{id:id(),branch:venue,item:'Тестовая позиция',quantity:'2',unit:'kg'});
  assert((await (await call('coffeehouses')).json()).branches.some(x=>x.id===venue));
  assert.equal((await (await call('writeoff_list',{branch:venue})).json()).entries[0].quantity,'2');
  const missing={id:id(),branch:venue,item:'Без измерений'};
  await api('owner','writeoffs',missing);
  const unmeasured=(await (await call('writeoff_list',{branch:venue})).json()).entries.find(row=>row.id===missing.id);
  assert.deepEqual([unmeasured.quantity,unmeasured.unit],['','']);
  assert.equal((await call('invoice_list',{branch:'kirova',day:today})).status,200);
  assert.deepEqual((await (await call('recipe_list',{section:'kitchen'})).json()).items,[]);
  assert.equal((await post('owner','grants/request',{...grant,id:id(),channel:'mcp',scopes:['chat.lead.read']})).status,403);
  assert(!(await mcp(null,'tools/list')).result.tools.some(x=>x.name==='lead_messages'));
  await api('owner','grants/permissions',change(rights,['guides.read']));
  assert.equal((await request(null,'/api/assistant/material-file?id='+checklist,{headers})).status,404);
  assert.equal((await call('lead_messages',{topic:lead.id})).status,403);
  assert(!(await api('owner','thread?id='+lead.id)).moderation.bot_reader);
  await api('owner','grants/revoke',{id:grant.id});
  assert.equal((await call('guide_list')).status,401);
});

test('writeoff 206 publishes a photo without measurements and retries the same draft',async t=>{
  const {api,upload,file}=await fixture(t);
  const photo=file(),row={id:id(),branch:'internal:prep-kitchen',item:'Без измерений',photo};
  assert.equal((await api('staff','writeoffs',row)).ready,false);
  assert.equal((await upload('staff',photo,png)).status,200);
  assert.deepEqual((await api('staff','writeoffs',{...row,quantity:'',unit:''})).uploaded,[photo.id]);
  await api('staff','entry/publish',{id:row.id});
  assert.equal((await api('staff','writeoffs',row)).ready,true);
  const {entries}=await api('staff','writeoffs?branch='+row.branch);
  assert.deepEqual(entries.map(e=>[e.quantity,e.unit,e.files[0].id]),[['','',photo.id]]);
});

test('writeoff photos and reasons remain optional, retryable and private until publication',async t=>{
  const {DB,request,post,api,upload,file}=await fixture(t);
  const photo=file(),row={id:id(),branch:'internal:prep-kitchen',item:'Учебный продукт',quantity:'1,5',unit:'kg',reason:'Повреждена упаковка',photo};
  assert.equal((await post('staff','writeoffs',{...row,reason:'x'.repeat(501)})).status,400);
  assert.equal((await post('staff','writeoffs',{...row,photo:file('scan.pdf','application/pdf',pdfFile)})).status,415);
  assert.equal((await post('staff','writeoffs',{...row,photo:{...photo,size:photoLimit+1}})).status,413);
  const draft=await api('staff','writeoffs',row);
  assert.equal(draft.ready,false);
  assert.equal((await api('other','writeoffs?branch=internal:prep-kitchen')).entries.length,0);
  assert.equal((await post('staff','entry/publish',{id:row.id})).status,409);
  assert.equal((await upload('other',photo,png)).status,404);
  assert.equal((await upload('staff',photo,Buffer.alloc(png.length))).status,415);
  assert.equal((await upload('staff',photo,png)).status,200);
  assert.equal((await request('staff','/api/attachment?id='+photo.id)).status,404);
  assert.deepEqual((await api('staff','writeoffs',row)).uploaded,[photo.id]);
  assert.equal((await post('staff','writeoffs',{...row,photo:undefined})).status,409);
  await Promise.all([api('staff','entry/publish',{id:row.id}),api('staff','entry/publish',{id:row.id})]);
  assert.equal((await api('staff','writeoffs',row)).ready,true);
  const entry=(await api('other','writeoffs?branch=internal:prep-kitchen')).entries[0];
  assert.equal(entry.reason,row.reason);assert.equal(entry.files.length,1);assert.equal(entry.files[0].id,photo.id);
  assert.deepEqual(Buffer.from(await (await request('other','/api/media-preview?id='+photo.id)).arrayBuffer()),png);
  assert.equal((await request(null,'/api/media-preview?id='+photo.id)).status,401);
  assert.equal((await post('staff','writeoffs',{...row,reason:'Другая причина'})).status,409);
  for(const scopes of [['writeoffs.read'],['invoices.read']]){
    const grant={id:id(),name:'Тестовый бот',channel:'api',scopes,days:7};
    await api('owner','grants/request',grant);
    const token='okb_'+(scopes[0]==='writeoffs.read'?'41':'42').repeat(32);
    await api('owner','grants/claim',{id:grant.id,digest:await sha256(token)});
    const result=await request(null,'/api/assistant/file?id='+photo.id,{headers:{'X-Okta-Token':token}});
    assert.equal(result.status,scopes[0]==='writeoffs.read'?200:403);
  }
  assert.equal((await request('staff','/api/storage/usage')).status,403);
  assert.equal((await request(null,'/api/storage/usage')).status,401);
  const usage=await api('owner','storage/usage');
  assert.equal(usage.groups.writeoffs,png.length);assert.equal(usage.used,png.length);assert.equal(usage.warning,false);
  assert.equal(await DB.prepare('SELECT COUNT(*) FROM board_entries WHERE id=?').bind(row.id).first('COUNT(*)'),1);
});

test('owner can set independent read access for recipes and teaching, including direct attachment paths',async t=>{
  const {request,api,post,begin,file,upload}=await fixture(t);
  const old=(await api('barista','state')).viewer.profile;
  const picture=file(),pdfBytes=pdfFile(),pdf=file('lesson.pdf','application/pdf',pdfBytes);
  const bar=begin('training',{area:'bar'},[]),kitchen=begin('training',{area:'kitchen'},[picture,pdf]);
  for(const entry of [bar,kitchen]){
    await api('owner','entry/begin',entry);
    if(entry===kitchen){await upload('owner',picture,png);await upload('owner',pdf,pdfBytes);}
    await api('owner','entry/publish',{id:entry.id});
  }
  const access={...old,material_reads:['recipes.kitchen','training.bar']};
  assert.equal((await post('barista','role/profile',access)).status,403);
  const saved=await api('owner','role/profile',access);
  assert.deepEqual((await api('barista','state')).viewer.profile.material_reads,access.material_reads);
  assert.deepEqual((await api('barista','entries?kind=training')).entries.map(row=>row.id),[bar.id]);
  assert.equal((await request('barista','/api/entries?kind=training&area=kitchen')).status,403);
  assert.equal((await request('barista','/api/recipes/drive?section=kmv')).status,403);
  assert.equal((await request('barista','/api/recipes/drive?section=kitchen')).status,200);
  assert.equal((await request('barista','/api/media-preview?id='+picture.id)).status,403);
  assert.equal((await request('barista','/api/document-page?source=training&id='+pdf.id)).status,403);
  const legacySave=await api('owner','role/profile',{...old,version:saved.version});
  assert.deepEqual((await api('barista','state')).viewer.profile.material_reads,access.material_reads);
  await api('owner','role/profile',{...old,material_reads:[],version:legacySave.version});
  assert.deepEqual((await api('barista','entries?kind=training')).entries,[]);
  assert.equal((await request('barista','/api/recipes/drive?section=kitchen')).status,403);
  assert.equal((await request('owner','/api/recipes/drive?section=kitchen')).status,200);
});

test('support 109 edits lesson text with scoped roles, a version guard and immutable attachments',async t=>{
  const {DB,api,post,begin,file,upload}=await fixture(t);
  const photo=file();
  const lesson=begin('training',{area:'kitchen',body:'Первый текст'},[photo]);
  await api('owner','entry/begin',lesson);assert.equal((await upload('owner',photo,png)).status,200);await api('owner','entry/publish',{id:lesson.id});
  for(const [user,role] of [['sous','sousChef'],['bar','barChef'],['kitchen','kitchenChef'],['manager','manager'],['staff','cook']]){
    await api(user,'state');await api('owner','role',{id:user,role});
  }
  const read=async()=> (await api('sous','entries?kind=training&area=kitchen')).entries.find(e=>e.id===lesson.id);
  const original=await read(),patch={id:lesson.id,version:original.version,title:'Обновлённый урок',body:'Новый текст'};
  assert.equal((await post('bar','entry/edit',patch)).status,403);
  assert.equal((await post('staff','entry/edit',patch)).status,403);
  assert.equal((await post('sous','entry/edit',{...patch,files:[]})).status,400);
  await api('sous','entry/edit',patch);
  assert.equal((await post('kitchen','entry/edit',patch)).status,409);
  const changed=await read();assert.equal(changed.title,patch.title);assert.equal(changed.body,patch.body);assert.notEqual(changed.version,original.version);
  assert.equal(changed.author,original.author);assert.equal(changed.created_at,original.created_at);assert.deepEqual(changed.files,original.files);
  await api('manager','entry/edit',{...patch,version:changed.version,body:'Текст руководителя'});
  assert.equal((await post('sous','entry/remove',{id:lesson.id})).status,403);
  const publish=begin('training',{area:'kitchen',body:'Новый урок'});assert.equal((await post('sous','entry/begin',publish)).status,403);
  await DB.prepare("UPDATE members SET active_format='fest' WHERE id='sous'").run();
  assert.equal((await post('sous','entry/edit',{...patch,version:changed.version})).status,403);
});
