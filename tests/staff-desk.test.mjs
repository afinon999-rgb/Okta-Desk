import {scheduleExtraHours} from '../src/server/schedule-extra-hours.js';
import {defaultRoles} from '../src/roles.js';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {mp4} from './media-samples.mjs';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {handleApi} from '../src/server/api.js';
import {workMaterials} from '../src/server/work-materials.js';
import {sweepVoiceObjects} from '../src/server/voice-cleanup.js';
import {dispatchNoteReminders} from '../src/server/personal-notes.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

const sample=await readFile(new URL('../public/desk-favicon-32.png',import.meta.url));
const animatedSticker=await readFile(new URL('./fixtures/animated-sticker.gif',import.meta.url));
const replacement=await readFile(new URL('../public/app-192.png',import.meta.url));
const id=()=>crypto.randomUUID();
async function reportFixture(t){
  const board=await fixture(t);
  await board.db.prepare("UPDATE members SET role='utility' WHERE id IN ('other','fest')").run();
  return board;
}
async function fixture(t){
  const folder=await mkdtemp(path.join(tmpdir(),'desk-staff-')),db=database();
  const env={DB:db,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
  async function request(actor,route,body,extra={},method){
    const headers=new Headers(extra);
    if(actor){headers.set('oai-authenticated-user-id',actor);headers.set('oai-authenticated-user-email',actor+'@desk.test');}
    if(body!==undefined&&!(body instanceof FormData)){headers.set('Content-Type','application/json');body=JSON.stringify(body);}
    return handleApi(new Request('https://desk.test/api/'+route,{headers,method:method||(body===undefined?'GET':'POST'),body}),env);
  }
  async function ok(...args){const r=await request(...args);assert.equal(r.status,200,await r.clone().text());return r.json();}
  for(const [actor,role,format] of [['owner','barista','brew'],['other','other','brew'],['peer','cook','brew'],['tech','techSpecialist','brew'],['lead','manager','brew'],['fest','barista','fest'],['tech2','techSpecialist','fest'],['pending','other','brew']]){
    await ok(actor,'format/choose',{...registrationDetails(actor+'@desk.test',format),format,role:role==='other'?'other':'barista'});
    if(actor!=='pending')await approveFixture(db,actor);
    await db.prepare('UPDATE members SET role=?,name=? WHERE id=?').bind(role,actor,actor).run();
  }
  return {db,env,request,ok};
}
function form(ticket,description='На экране пропадает текст',image=sample,mime='image/png'){
  const data=new FormData();data.set('id',ticket);data.set('description',description);
  if(image)data.set('file',new Blob([image],{type:mime}),'screen');
  return data;
}
function editForm(ticket,version,description,image=null,mime='image/png',remove=false){
  const data=new FormData();data.set('id',ticket);data.set('version',String(version));data.set('description',description);
  if(image)data.set('file',new Blob([image],{type:mime}),'screen');
  if(remove)data.set('remove_image','1');
  return data;
}
function customStickerForm(stickerId,label='Тестовый стикер',image=sample,mime='image/png'){
  const data=new FormData();data.set('id',stickerId);data.set('label',label);
  if(image)data.set('file',new Blob([image],{type:mime}),'sticker');
  return data;
}
function avatarForm(kind,version,image=sample,mime='image/png',target=null,remove=false){
  const data=new FormData();data.set('kind',kind);data.set('version',String(version));
  if(target!==null)data.set('id',target);
  if(image)data.set('file',new Blob([image],{type:mime}),'avatar');
  if(remove)data.set('remove','1');
  return data;
}
test('both workspaces and all approved staff roles share exactly three poker tables and keep their work privileges',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-03T12:00:00+03:00'));
  const {ok,request}=await fixture(t);
  const custom='custom:'+id();
  await ok('owner','role/profile',{id:custom,title:'Стажёр',area:'all',lead:false,permissions:[],participates:false,version:0});
  await ok('owner','role',{id:'peer',role:custom});
  for(const actor of ['other','owner','lead','tech','peer','fest','tech2'])assert.equal((await ok(actor,'poker')).tables.length,3);
  for(const actor of ['other','fest'])await ok(actor,'poker',{requestId:id(),command:'join',table:1});
  const view=(await ok('tech2','poker?table=1')).table;
  assert.deepEqual(view.players.map(p=>p.name).sort(),['fest','other']);assert(view.players.every(p=>!p.hole));
  assert.equal((await ok('other','poker?table=1')).table.players.filter(p=>p.hole).length,1);
  assert.equal((await request('fest','thread?id=bar')).status,200);
  assert.equal((await request('other','direct',{person_id:'peer'})).status,200);
  for(const route of ['poker','support','notebook']){
    assert.equal((await request(null,route)).status,401);assert.equal((await request('pending',route)).status,403);
  }
  assert.equal((await request('newperson','format/choose',{...registrationDetails('newperson@desk.test'),format:'brew',role:'techSpecialist'})).status,400);
});
test('a report reaches the owner, checks screenshot bytes, and isolates the author, format and technical review',async t=>{
  const {db,env,request,ok}=await reportFixture(t),ticket=id(),where='support/image?id='+ticket;
  const submitted=await Promise.all([ok('other','support',form(ticket)),ok('other','support',form(ticket))]);
  assert.equal(submitted.filter(r=>r.created).length,1);assert.equal(submitted[0].seq,submitted[1].seq);
  const second=id();await ok('fest','support',form(second,'Нет подписи',null));
  for(const [actor,rows] of [['other',[ticket]],['tech',[ticket]],['tech2',[second]],['fest',[second]],['owner',[second,ticket]],['lead',[]],['peer',[]]]){
    const {items}=await ok(actor,'support');assert.deepEqual(items.map(r=>r.id),rows);assert(items.every(r=>!('object_key' in r)));
  }
  assert(!('open_reports' in await ok('owner','activity')));
  assert.deepEqual(await ok('owner','activity/notices',{events:[{kind:'support',path:'/#support'}]}),{keep:[],notices:[]});
  assert(!('open_reports' in await ok('tech','activity')));
  for(const actor of ['other','owner','tech']){
    const res=await request(actor,where);assert.equal(res.status,200);assert.match(res.headers.get('Cache-Control'),/no-store/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),sample);assert.equal((await request(actor,where,undefined,{},'HEAD')).status,200);
  }
  for(const actor of ['tech2','peer','lead'])assert.equal((await request(actor,where)).status,404);
  assert.equal((await request(null,where)).status,401);assert.equal((await request('pending',where)).status,403);
  assert.equal((await request('other','support',form(ticket,'Другое описание',null))).status,409);
  assert.equal((await request('other','support',form(id(),'Ошибка',Buffer.from('plain text')))).status,415);
  assert.equal((await request('other','support',form(id(),'Ошибка',sample,'image/gif'))).status,415);
  const review={id:ticket,version:1,status:'in_progress',response:'Проверяем на iPad'};
  for(const actor of ['other','lead','peer'])assert.equal((await request(actor,'support/update',review)).status,403);
  assert.equal((await request('tech2','support/update',review)).status,404);
  assert.deepEqual(await ok('tech','support/update',review),await ok('tech','support/update',review));
  assert.equal((await request('owner','support/update',{...review,response:'Иной ответ'})).status,409);
  assert.equal((await ok('other','support')).items[0].response,review.response);
  assert(!('open_reports' in await ok('owner','activity?chat=all')));
  await ok('owner','support/update',{...review,id:second,status:'resolved'});
  const key=await db.prepare('SELECT object_key FROM support_reports WHERE id=?').bind(ticket).first('object_key');
  await env.BUCKET.put(key,Buffer.from('different'));assert.notEqual((await request('other',where)).status,200);
});
test('a report accepts several checked screenshots and a seekable recording atomically, including concurrent retries',async t=>{
  const {db,env,request,ok}=await reportFixture(t),ticket=id(),operation=id(),title='Тест вложений';
  const create=(op=operation,video=mp4)=>{
    const data=form(ticket,title);data.set('operation',op);
    data.append('attachment',new Blob([replacement],{type:'image/png'}),'private.png');
    data.append('attachment',new Blob([video],{type:'video/mp4'}),'screen.mp4');return data;
  };
  assert.equal((await request('other','support?media=1',create(operation,Buffer.from('bad')))).status,415);
  assert(!(await ok('other','support')).items.some(r=>r.id===ticket));
  const put=env.BUCKET.put,attempted=[];
  env.BUCKET.put=async(key,...args)=>{
    attempted.push(key);
    const object=await put(key,...args);
    return attempted.length===2?null:object;
  };
  try{assert.equal((await request('other','support?media=1',create())).status,503);}
  finally{env.BUCKET.put=put;}
  assert(!(await ok('other','support')).items.some(r=>r.id===ticket));
  for(const key of attempted)assert.equal(await env.BUCKET.head(key),null);
  const results=await Promise.all([ok('other','support?media=1',create()),ok('other','support?media=1',create())]);
  assert.equal(results.filter(r=>r.created).length,1);
  let row=(await ok('tech','support')).items.find(r=>r.id===ticket);
  assert.equal(row.has_image,1);assert.deepEqual(row.attachments.map(f=>f.mime),['image/png','video/mp4']);
  const [photo,video]=row.attachments;
  const path='support/attachment?id='+ticket+'&file='+video.id;
  for(const person of ['tech','owner','other']){
    const served=await request(person,path,undefined,{Range:'bytes=0-15'});
    assert.equal(served.status,206);assert.deepEqual(Buffer.from(await served.arrayBuffer()),mp4.subarray(0,16));
  }
  for(const person of ['peer','tech2','fest'])assert.equal((await request(person,path)).status,404);
  assert.equal((await request('other','support?media=1',create(id()))).status,409);
  const old=await db.prepare('SELECT object_key FROM board_uploads WHERE id=?').bind(photo.id).first('object_key');
  const editId=id(),edit=()=>{const f=editForm(ticket,1,'Сокращено');f.set('operation',editId);f.append('remove_attachment',photo.id);return f;};
  await ok('other','support/edit?media=1',edit());await ok('other','support/edit?media=1',edit());
  assert.equal(await env.BUCKET.head(old),null);
  row=(await ok('other','support')).items.find(r=>r.id===ticket);
  assert.equal(row.version,2);assert.deepEqual(row.attachments.map(f=>f.id),[video.id]);
  assert.equal((await request('other',path)).status,200);
});

test('the original screenshot editor counts photos already saved in a multi-file report',async t=>{
  const {request,ok}=await reportFixture(t),ticket=id(),bundle=form(ticket,'Десять фото',null);
  bundle.set('operation',id());
  for(let i=0;i<10;i++)bundle.append('attachment',new Blob([sample],{type:'image/png'}),i+'.png');
  await ok('other','support?media=1',bundle);
  const edit=editForm(ticket,1,'Десять фото',replacement);
  const response=await request('other','support/edit',edit);
  assert.equal(response.status,400);
  const report=(await ok('other','support')).items.find(r=>r.id===ticket);
  assert.equal(report.version,1);assert.equal(report.has_image,0);assert.equal(report.attachments.length,10);
});

test('only the author edits a report with versioned retries and complete screenshot cleanup',async t=>{
  const {db,env,request,ok}=await reportFixture(t),ticket=id(),imagePath='support/image?id='+ticket;
  await ok('other','support',form(ticket,'Исходное описание'));
  const firstKey=await db.prepare('SELECT object_key FROM support_reports WHERE id=?').bind(ticket).first('object_key');
  const firstEdit=editForm(ticket,1,'Уточнённое описание');
  assert.deepEqual(await ok('other','support/edit',firstEdit),{id:ticket,version:2});
  assert.deepEqual(await ok('other','support/edit',editForm(ticket,1,'Уточнённое описание')),{id:ticket,version:2});
  assert.equal((await request('other','support/edit',editForm(ticket,1,'Другой текст'))).status,409);
  for(const actor of ['peer','tech','owner'])assert.equal((await request(actor,'support/edit',editForm(ticket,2,'Чужая правка'))).status,404);
  assert.equal((await request('other','support/edit',{id:ticket,version:2,description:'JSON запрещён'})).status,415);
  const review={id:ticket,version:2,status:'in_progress',response:'Проверьте исправление',request_confirmation:true};
  await ok('tech','support/update',review);
  await ok('other','support/edit',editForm(ticket,3,'Описание после ответа'));
  let row=await db.prepare('SELECT * FROM support_reports WHERE id=?').bind(ticket).first();
  assert.equal(row.version,4);assert.equal(row.status,'in_progress');assert.equal(row.verification,'waiting');assert.equal(row.response,review.response);
  assert.equal(row.object_key,firstKey);assert.equal(await env.BUCKET.head(firstKey)!==null,true);

  const replace=()=>editForm(ticket,4,'Описание после ответа',replacement);
  assert.deepEqual(await ok('other','support/edit',replace()),{id:ticket,version:5});
  const secondKey=await db.prepare('SELECT object_key FROM support_reports WHERE id=?').bind(ticket).first('object_key');
  assert.notEqual(secondKey,firstKey);assert.equal(await env.BUCKET.head(firstKey),null);assert.notEqual(await env.BUCKET.head(secondKey),null);
  assert.deepEqual(await ok('other','support/edit',replace()),{id:ticket,version:5});
  assert.equal(await db.prepare('SELECT object_key FROM support_reports WHERE id=?').bind(ticket).first('object_key'),secondKey);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),0);
  let response=await request('other',imagePath);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),replacement);
  for(const actor of ['peer','tech2'])assert.equal((await request(actor,imagePath)).status,404);

  assert.equal((await request('other','support/edit',editForm(ticket,5,'Несовместимые поля',sample,'image/png',true))).status,400);
  assert.equal((await request('other','support/edit',editForm(ticket,5,'Повреждённый файл',Buffer.from('not a png')))).status,415);
  assert.equal((await request('other','support/edit',editForm(ticket,5,'Неподдерживаемый формат',sample,'image/gif'))).status,415);
  assert.deepEqual(await ok('other','support/edit',editForm(ticket,5,'Без скриншота',null,'image/png',true)),{id:ticket,version:6});
  assert.equal(await env.BUCKET.head(secondKey),null);
  assert.deepEqual(await ok('other','support/edit',editForm(ticket,5,'Без скриншота',null,'image/png',true)),{id:ticket,version:6});
  assert.equal((await request('other',imagePath)).status,404);
  row=(await ok('other','support')).items.find(item=>item.id===ticket);
  assert.equal(row.version,6);assert.equal(row.description,'Без скриншота');assert.equal(row.has_image,0);
  assert.equal(row.status,'in_progress');assert.equal(row.verification,'waiting');

  const store=env.BUCKET,put=store.put;let uploaded;
  store.put=async(...args)=>{
    const object=await put(...args);uploaded=args[0];
    await db.prepare("UPDATE support_reports SET description='Параллельная правка',version=version+1 WHERE id=?").bind(ticket).run();
    return object;
  };
  assert.equal((await request('other','support/edit',editForm(ticket,6,'Проигравшая правка',sample))).status,409);
  store.put=put;
  assert(uploaded);assert.equal(await store.head(uploaded),null);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),0);
  assert.equal(await db.prepare('SELECT version FROM support_reports WHERE id=?').bind(ticket).first('version'),7);
});
test('support access checker counts both queues without exposing ticket data or sending replies',()=>{
  execFileSync('python3',['-B',fileURLToPath(new URL('./support_access_check.py',import.meta.url))],{stdio:'pipe'});
});

test('technical API token can read screenshots and respond only to its assigned queue and can be revoked',async t=>{
  const {ok,request,db}=await reportFixture(t),ticket=id(),grantId=id();
  await ok('other','support',form(ticket));await ok('fest','support',form(id(),'Второй формат',null));
  const grant={id:grantId,name:'Разбор ошибок',channel:'api',scopes:['support.read','support.manage'],days:7,account:'tech'};
  assert.equal((await request('owner','grants/request',{...grant,account:'other'})).status,403);
  assert.equal((await request('owner','grants/request',{...grant,scopes:['support.read','chat.read']})).status,400);
  await ok('owner','grants/request',grant);
  const raw='okb_'+createHash('sha256').update(id()).digest('hex'),headers={'X-Okta-Token':raw};
  await ok('owner','grants/claim',{id:grantId,digest:createHash('sha256').update(raw).digest('hex')});
  const run=(tool,args={})=>request(null,'assistant/run',{tool,arguments:args},headers);
  assert.deepEqual((await ok(null,'assistant/run',undefined,headers)).tools.map(x=>x.name).sort(),
    ['support_diagnostics','support_messages','support_post_message','support_reports','support_screenshot','support_update']);
  const info=(await ok(null,'assistant/run',undefined,headers)).tools;
  assert.deepEqual(info.find(x=>x.name==='support_update').annotations,{readOnlyHint:false,destructiveHint:true});
  assert.equal(info.find(x=>x.name==='support_post_message').annotations.readOnlyHint,false);
  const update={id:ticket,version:1,status:'in_progress',response:'Синтетическая проверка'};
  for(const fields of [{version:undefined},{version:'1'},{status:'other'},{request_confirmation:'false'},{extra:true}]){
    assert.equal((await run('support_update',{...update,...fields})).status,400);
  }
  assert.deepEqual(await (await run('support_diagnostics')).json(),{items:[],truncated:false});
  assert.equal((await run('support_diagnostics',{id:ticket})).status,400);
  let response=await run('support_reports');assert.equal(response.status,200);assert.deepEqual((await response.json()).items.map(i=>i.id),[ticket]);
  response=await run('support_screenshot',{id:ticket});assert.equal(response.status,200);assert.equal((await response.json()).image.data,sample.toString('base64'));
  const additional=id(),bundle=form(additional);
  bundle.append('attachment',new Blob([replacement],{type:'image/png'}),'one.png');
  bundle.append('attachment',new Blob([mp4],{type:'video/mp4'}),'screen.mp4');bundle.set('operation',id());
  await ok('other','support?media=1',bundle);
  const files=(await (await run('support_reports')).json()).items.find(r=>r.id===additional).attachments;
  response=await run('support_screenshot',{id:additional,file:files[0].id});assert.equal(response.status,200);
  assert.equal((await response.json()).image.data,replacement.toString('base64'));
  assert.equal((await run('support_screenshot',{id:ticket,file:files[0].id})).status,404);
  assert.equal((await run('support_screenshot',{id:additional,file:files[1].id})).status,415);
  response=await run('support_post_message',{id:ticket,token:id(),body:'Уточнение специалиста'});assert.equal(response.status,200);
  response=await run('support_messages',{id:ticket});assert.equal(response.status,200);
  assert.equal((await response.json()).items[0].body,'Уточнение специалиста');
  response=await run('support_update',{id:ticket,version:1,status:'in_progress',response:'Проверьте исправление в приложении.',request_confirmation:true});assert.equal(response.status,200);
  assert.equal((await run('support_update',{id:ticket,version:2,status:'resolved',response:'Исправление проверено'})).status,409);
  assert.equal((await run('support_update',{id:ticket,version:2,status:'resolved',response:'Ответ',owner_override:true})).status,403);
  assert.equal((await request(null,'support/feedback',{id:ticket,version:2,accepted:true},headers)).status,403);
  await ok('other','support/feedback',{id:ticket,version:2,accepted:true});
  for(const tool of ['coffeehouses','chat_messages','read_image','create_reminder'])assert.equal((await run(tool)).status,403);
  assert.equal((await request(null,'poker',undefined,headers)).status,403);
  assert.equal((await request(null,'notebook',undefined,headers)).status,403);
  await db.prepare("UPDATE members SET role='cook' WHERE id='tech'").run();assert.equal((await run('support_reports')).status,403);
  await db.prepare("UPDATE members SET role='techSpecialist' WHERE id='tech'").run();
  await ok('owner','grants/revoke',{id:grantId});assert.equal((await run('support_reports')).status,401);
  assert.equal((await run('support_diagnostics')).status,401);
});

test('report conversations stay with the author and assigned format, and the author can reopen a confirmed report',async t=>{
  const {ok,request}=await reportFixture(t);
  for(const [author,specialist,outsider] of [['other','tech','tech2'],['fest','tech2','tech']]){
    const ticket=id(),messages='support/messages?id='+ticket;
    await ok(author,'support',form(ticket,'Синтетическое обращение',null));
    const post={id:ticket,token:id(),body:'Дополнительные сведения'};
    assert.equal((await request(outsider,messages)).status,404);
    assert.equal((await request(outsider,'support/messages',post)).status,404);
    assert.deepEqual(await ok(author,'support/messages',post),await ok(author,'support/messages',post));
    assert.equal((await request(author,'support/messages',{...post,body:'Изменённый текст'})).status,409);
    await ok(specialist,'support/messages',{id:ticket,token:id(),body:'Уточнение'});
    const view=await ok(author,messages);
    assert.deepEqual(view.items.map(item=>[item.side,item.own,item.body]),[
      ['author',1,post.body],['specialist',0,'Уточнение']
    ]);
    const review={id:ticket,version:1,response:'Исправление готово',status:'in_progress',request_confirmation:true};
    await ok(specialist,'support/update',review);
    await ok(author,'support/feedback',{id:ticket,version:2,accepted:true});
    const reopen={id:ticket,version:3,reopen:true,accepted:false,feedback:'Проблема повторилась'};
    assert.equal((await request(specialist,'support/feedback',reopen)).status,404);
    assert.deepEqual(await ok(author,'support/feedback',reopen),await ok(author,'support/feedback',reopen));
    const row=(await ok(author,'support')).items.find(item=>item.id===ticket);
    assert.equal(row.status,'in_progress');
    assert.equal(row.verification,'needs_work');
    assert.equal((await ok(author,messages)).items.length,2);
  }
});

test('opening dish stock is location-specific and retried breakage is applied once',async t=>{
  const {ok,request}=await fixture(t);
  const previous={id:id(),kind:'breakage',branch:'kirova',title:'Чашка эспрессо',quantity:1};
  await ok('peer','work-materials',previous);
  const count={...previous,id:id(),set_stock:true,quantity:12,version:0,broken:0};
  assert.equal((await request('peer','work-materials',count)).status,403);
  assert.equal((await request('owner','work-materials',{...count,branch:'internal:prep-kitchen'})).status,400);
  await ok('lead','work-materials',count);
  await ok('owner','work-materials',{...count,branch:'oktyabrya',id:id(),quantity:18});
  const remaining=async()=>Object.fromEntries((await ok('peer','work-materials?kind=breakage')).stock.map(row=>[row.branch,row.quantity-row.broken]));
  assert.deepEqual(await remaining(),{kirova:12,oktyabrya:18});
  const breakage={...previous,id:id(),title:'ЧАШКА  эспрессо',quantity:3};
  await Promise.all([ok('peer','work-materials',breakage),ok('peer','work-materials',breakage)]);
  assert.deepEqual(await remaining(),{kirova:9,oktyabrya:18});
  const recount={...count,id:id(),quantity:15,version:1,broken:3};
  assert.equal((await request('owner','work-materials',{...recount,broken:0})).status,409);
  await ok('owner','work-materials',recount);
  await ok('owner','work-materials',{id:breakage.id,kind:'breakage',remove:true});
  assert.deepEqual(await remaining(),{kirova:15,oktyabrya:18});
  const current={...previous,id:id(),quantity:2};
  await ok('peer','work-materials',current);
  assert.deepEqual(await remaining(),{kirova:13,oktyabrya:18});
  await ok('owner','work-materials',{id:current.id,kind:'breakage',remove:true});
  assert.deepEqual(await remaining(),{kirova:15,oktyabrya:18});
});

test('managers and both chefs can enter opening dish stock once per item and location while the owner controls corrections',async t=>{
  const {ok,request,db}=await fixture(t);
  const stock=()=>ok('peer','work-materials?kind=breakage');
  const count={id:id(),kind:'breakage',set_stock:true,branch:'kirova',title:'Тестовая тарелка',quantity:0,version:0,broken:0};
  for(const [role,title] of [['manager','Тарелка'],['barChef','Кофейная пара'],['kitchenChef','Соусник']]){
    await ok('owner','role',{id:'lead',role});
    const opening={...count,id:id(),title,quantity:8};
    await ok('lead','work-materials',opening);
    await ok('lead','work-materials',opening);
    assert.equal((await request('lead','work-materials',{...opening,id:id(),title:' '+title.toUpperCase()+' ',quantity:100})).status,409);
    const correction={...opening,id:id(),quantity:9,version:1};
    assert.equal((await request('lead','work-materials',correction)).status,403);
    const entry={id:id(),kind:'breakage',branch:'kirova',title,quantity:2};
    await ok('peer','work-materials',entry);
    assert.equal((await request('lead','work-materials',{id:entry.id,kind:'breakage',remove:true})).status,403);
    const row=(await stock()).stock.find(item=>item.branch==='kirova'&&item.title===title);
    assert.equal(row.quantity-row.broken,6);assert.equal(row.version,1);
    await ok('owner','work-materials',{...correction,broken:2});
    await ok('lead','work-materials',{...opening,id:id(),branch:'oktyabrya',quantity:0});
  }
  const concurrent=await Promise.all([10,20].map(quantity=>request('lead','work-materials',{...count,id:id(),quantity})));
  assert.deepEqual(concurrent.map(response=>response.status).sort(),[200,409]);
  assert.equal((await stock()).stock.filter(item=>item.title===count.title).length,1);
  assert.equal((await request('lead','work-materials',{...count,branch:'internal:prep-kitchen'})).status,400);
  assert.equal((await request('fest','work-materials',count)).status,403);
  assert.equal((await request('pending','work-materials',count)).status,403);
  const readOnly={id:'barChef',title:'Шеф бара',area:'bar',lead:true,permissions:[],participates:false,version:0};
  await ok('owner','role',{id:'lead',role:'barChef'});
  const {viewer:beforeChange}=await ok('lead','state');
  await ok('owner','role/profile',readOnly);
  const newDish={...count,id:id(),title:'Новая чашка'};
  await assert.rejects(workMaterials(db,beforeChange,new URLSearchParams(),newDish),{status:403});
  assert.equal((await request('lead','work-materials',newDish)).status,403);
  const custom='custom:'+id();
  await ok('owner','role/profile',{id:custom,title:'Наставник смены',area:'all',lead:true,permissions:[],version:0});
  await ok('owner','role',{id:'lead',role:custom});
  assert.equal((await request('lead','work-materials',{...count,id:id(),title:'Новая чашка',is_owner:true,role:'manager'})).status,403);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM dish_stocks WHERE title='Новая чашка'").first('n'),0);
});

test('warehouse links have independent versions, staff previews and role-limited editing',async t=>{
  const {ok,request}=await fixture(t);
  const initial=(await ok('lead','warehouses')).items;
  assert.deepEqual(initial.map(item=>[item.id,item.url]),[['prep',''],['training',''],['domodedovo','']]);
  const sheet={id:'prep',url:'https://docs.google.com/spreadsheets/d/example/edit#gid=42',version:0};
  assert.equal((await ok('peer','warehouses')).editable,false);
  assert.equal((await request('pending','warehouses')).status,403);
  assert.equal((await request('fest','warehouses')).status,403);
  assert.equal((await request('peer','warehouses',sheet)).status,403);
  await ok('lead','warehouses',sheet);
  const preview=await ok('peer','warehouses');
  assert.equal(preview.items[0].url,sheet.url.replace('/edit','/preview'));
  assert.equal((await request('owner','warehouses',{...sheet,url:'https://not-google.example/spreadsheets/d/example/edit'})).status,400);
  assert.deepEqual(await ok('owner','warehouses',sheet),await ok('owner','warehouses',sheet));
  assert.equal((await request('owner','warehouses',{...sheet,url:''})).status,409);
  const links=(await ok('lead','warehouses')).items;
  assert.deepEqual(links.map(item=>item.url),[sheet.url,'','']);
});

test('weekly extra hours respect the selected direction and each recipient without modifying the published schedule',async t=>{
  const {ok,request,db}=await fixture(t);
  const write={area:'kitchen',day:'2026-12-04',member_id:'peer',minutes:90,version:0,write_id:id()};
  assert.equal((await request('peer','schedule/extra-hours',write)).status,403);
  assert.equal((await request('lead','schedule/extra-hours',{...write,member_id:'fest'})).status,404);
  await ok('lead','schedule/extra-hours',write);
  assert.deepEqual(await ok('lead','schedule/extra-hours',write),{version:1});
  assert.equal((await request('lead','schedule/extra-hours',{...write,write_id:id()})).status,409);
  await ok('lead','schedule/extra-hours',{...write,day:'2026-12-03',minutes:45,write_id:id()});
  await ok('lead','schedule/extra-hours',{...write,day:'2026-12-05',minutes:120,write_id:id()});
  const week='schedule/extra-hours?area=kitchen&day=2026-12-04';
  assert.deepEqual((await ok('peer',week)).items.map(item=>item.minutes),[45,90]);
  assert.equal((await ok('peer','schedule/extra-hours?area=kitchen&day=2026-12-05')).items[0].minutes,120);
  assert.equal((await request('peer','schedule/extra-hours?area=bar&day=2026-12-04')).status,403);
  assert.equal((await ok('lead','schedule/extra-hours?area=bar&day=2026-12-04')).items.length,0);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM schedule_publication').first('n'),0);
});

test('leaders can make personal assignments across departments while ordinary recipients stay scoped',async t=>{
  const {ok,request}=await fixture(t);
  await ok('owner','role',{id:'tech',role:'barChef'});
  await ok('owner','role',{id:'lead',role:'kitchenChef'});
  const task={branch:'kirova',title:'Проверить поставку',details:'',area:'kitchen',audience:'everyone',
    person_id:'tech',time:'09:00',start_date:'2026-12-04',repeat_mode:'once'};
  const saved=await ok('lead','task',{...task,id:id()});
  const assigned=(await ok('tech','state?day=2026-12-04&branch=kirova')).tasks.find(item=>item.id===saved.id);
  assert.equal(assigned.person_id,'tech');
  await ok('tech','task',{...task,id:id(),area:'bar',person_id:'lead'});
  await ok('lead','task',{...task,id:id(),person_id:'owner'});
  assert.equal((await request('tech','task',{...task,id:id(),area:'bar',person_id:'peer'})).status,403);
  assert.equal((await request('lead','task',{...task,id:id(),area:'bar'})).status,403);
});
test('leadership notes are personal across reads, changes, completion and timed reminders',async t=>{
  const {db,env,ok,request}=await fixture(t),note=id(),origin='https://desk.test';
  const due=Math.ceil(Date.now()/60000)*60000+60000,save={action:'save',id:note,version:0,body:'Заказать зерно',due_at:due};
  for(const actor of ['other','peer','tech','fest']){
    assert.equal((await request(actor,'notebook')).status,403);assert.equal((await request(actor,'notebook',save)).status,403);
  }
  assert.deepEqual(await ok('lead','notebook',save),await ok('lead','notebook',save));
  assert.equal((await ok('lead','notebook')).items[0].body,save.body);assert.deepEqual((await ok('owner','notebook')).items,[]);
  assert.equal((await request('owner','notebook',{...save,version:1,body:'Чужая запись'})).status,404);
  await ok('owner','notebook',{action:'delete',id:note,version:1});assert.equal((await ok('lead','notebook')).items.length,1);
  await ok('lead','notebook',{...save,version:1,due_at:due+60000});
  assert.equal((await request('lead','notebook',{...save,version:1,body:'Устарело'})).status,409);
  const next=()=>db.prepare('SELECT next_push FROM personal_notes WHERE id=?').bind(note).first('next_push');
  await dispatchNoteReminders(env,origin,due);assert.equal(await next(),due+60000);
  await Promise.all([dispatchNoteReminders(env,origin,due+60000),dispatchNoteReminders(env,origin,due+60000)]);
  assert.equal(await next(),null);
  await db.prepare('UPDATE personal_notes SET due_at=? WHERE id=?').bind(due-180000,note).run();
  assert.equal((await ok('lead','activity')).due_notes,1);assert.equal((await ok('owner','activity')).due_notes,0);
  await ok('lead','notebook',{id:note,version:2,action:'done',done:true});assert.equal((await ok('lead','activity')).due_notes,0);
  assert.equal((await ok('lead','notebook?done=1')).items[0].id,note);
  await ok('lead','notebook',{action:'done',id:note,version:3,done:false});
  await ok('lead','notebook',{action:'delete',id:note,version:4});assert.deepEqual((await ok('lead','notebook')).items,[]);
});

test('only the author of the current answer can confirm a repair or return it for more work',async t=>{
  const {ok,request}=await reportFixture(t);
  for(const [author,specialist,outsider] of [['other','tech','peer'],['fest','tech2','other']]){
    const ticket=id();
    await ok(author,'support',form(ticket,'Синтетическое обращение',null));
    const review={id:ticket,version:1,response:'Исправление доступно. Проверьте результат.',status:'in_progress',request_confirmation:true};
    assert.equal((await request(author,'support/feedback',{id:ticket,version:1,accepted:true})).status,409);
    await ok(specialist,'support/update',review);
    const current=(await ok(author,'support')).items.find(item=>item.id===ticket);
    assert.equal(current.verification,'waiting');assert.equal(current.own_report,1);
    const approval={id:ticket,version:current.version,accepted:true};
    for(const actor of [specialist,'owner',outsider]){
      assert.equal((await request(actor,'support/feedback',approval)).status,404);
    }
    assert.equal((await request(specialist,'support/update',{...review,version:2,status:'resolved',request_confirmation:false})).status,409);
    assert.equal((await request(author,'support/feedback',{...approval,accepted:false,feedback:' '})).status,400);
    const feedback={...approval,accepted:false,feedback:'На маленьком экране осталась ошибка.'};
    assert.deepEqual(await ok(author,'support/feedback',feedback),await ok(author,'support/feedback',feedback));
    assert.equal((await request(author,'support/feedback',approval)).status,409);
    const again=(await ok(specialist,'support')).items.find(item=>item.id===ticket);
    assert.equal(again.status,'in_progress');assert.equal(again.verification,'needs_work');assert.equal(again.feedback,feedback.feedback);
    await ok(specialist,'support/update',{...review,version:3,response:'Маленький экран исправлен. Проверьте ещё раз.'});
    assert.equal((await request(author,'support/feedback',approval)).status,409);
    const confirmed={...approval,version:4};
    const double=await Promise.all([ok(author,'support/feedback',confirmed),ok(author,'support/feedback',confirmed)]);
    assert.deepEqual(double[0],double[1]);assert.equal(double[0].version,5);
    const finished=(await ok(specialist,'support')).items.find(item=>item.id===ticket);
    assert.equal(finished.status,'resolved');assert.equal(finished.verification,'confirmed');assert.equal(finished.own_report,0);
  }
});

test('the waiting-confirmation filter preserves report access and excludes every other state',async t=>{
  const {ok,request}=await reportFixture(t);
  for(const [author,specialist,outsider] of [['other','tech','peer'],['fest','tech2','other']]){
    const ticket=id();
    await ok(author,'support',form(ticket,'Синтетическая проверка вкладки',null));
    assert.equal((await ok(author,'support?status=new')).items[0].id,ticket);
    assert.deepEqual((await ok(author,'support?verification=waiting')).items,[]);
    const review={id:ticket,version:1,response:'Исправление доступно. Проверьте результат.',status:'in_progress',request_confirmation:true};
    await ok(specialist,'support/update',review);
    for(const actor of [author,specialist,'owner'])assert.deepEqual((await ok(actor,'support?verification=waiting')).items.map(item=>item.id),[ticket]);
    assert.deepEqual((await ok(outsider,'support?verification=waiting')).items,[]);
    assert.deepEqual((await ok(author,'support?status=new')).items,[]);
    assert.equal((await request(author,'support?verification=needs_work')).status,400);
    await ok(author,'support/feedback',{id:ticket,version:2,accepted:false,feedback:'Нужна ещё одна синтетическая проверка.'});
    for(const actor of [author,specialist,'owner'])assert.deepEqual((await ok(actor,'support?verification=waiting')).items,[]);
    await ok(specialist,'support/update',{...review,version:3,response:'Проверьте ещё раз.'});
    assert.deepEqual((await ok(author,'support?verification=waiting')).items.map(item=>item.id),[ticket]);
    await ok(author,'support/feedback',{id:ticket,version:4,accepted:true,feedback:''});
    assert.deepEqual((await ok(author,'support?verification=waiting')).items,[]);
    assert.deepEqual((await ok(specialist,'support?status=resolved')).items.map(item=>item.id),[ticket]);
  }
});

test('manual owner decisions keep author feedback and never attest for the author',async t=>{
  const {ok,request}=await reportFixture(t),ticket=id();
  await ok('other','support',form(ticket,'Синтетическое обращение',null));
  const review={id:ticket,version:1,response:'Проверьте исправление.',status:'in_progress',request_confirmation:true};
  await ok('tech','support/update',review);
  const close={id:ticket,version:2,response:review.response,status:'resolved',owner_override:true};
  for(const actor of ['other','tech','tech2'])assert.equal((await request(actor,'support/update',close)).status,403);
  assert.equal((await request('owner','support/update',{...close,owner_override:false})).status,409);
  assert.equal((await request('owner','support/update',{...close,owner_override:'true'})).status,400);
  const row=async()=>(await ok('other','support')).items.find(item=>item.id===ticket);
  assert.deepEqual(await ok('owner','support/update',close),await ok('owner','support/update',close));
  assert.equal((await row()).verification,'none');
  const feedback='Нужна повторная проверка.';
  await ok('other','support/feedback',{id:ticket,version:3,reopen:true,accepted:false,feedback});
  assert.equal((await request('owner','support/update',close)).status,409);
  assert.equal((await request('tech','support/update',{...close,version:4,status:'new',owner_override:false})).status,409);
  await ok('owner','support/update',{...close,version:4,status:'new'});
  const reopened=await row();
  assert.equal(reopened.status,'new');assert.equal(reopened.verification,'none');assert.equal(reopened.feedback,feedback);
  await ok('tech','support/update',{...review,version:5});
  await ok('other','support/feedback',{id:ticket,version:6,accepted:true});
  assert.equal((await row()).verification,'confirmed');
});

test('the reviewed REG.RU migration preserves staff and rollback data across retries',()=>{
  execFileSync('python3',[fileURLToPath(new URL('./staff_desk_schema.py',import.meta.url))]);
});

test('each REG.RU migration command verifies its staged receipt and its share of the complete release journal', {skip:process.platform!=='linux'}, ()=>{
  execFileSync('python3',[fileURLToPath(new URL('./staff_migration_command.py',import.meta.url))]);
});

test('a web-v53 database advances through all three changes with separate reusable pre-change backups',()=>{
  execFileSync('python3',[fileURLToPath(new URL('./staff_release_migrations.py',import.meta.url))]);
});

test('screenshots are collected after a revoked upload even if the first cleanup fails',async t=>{
  const {db,env,request}=await reportFixture(t),store=env.BUCKET,put=store.put,remove=store.delete;
  env.BUCKET=undefined;assert.equal((await request('other','support',form(id()))).status,503);env.BUCKET=store;
  let uploaded;
  store.put=async(key,...args)=>{
    const object=await put(key,...args);uploaded=key;
    await db.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='other'").run();
    return object;
  };
  store.delete=async()=>{throw Error('Temporary outage');};
  assert.equal((await request('other','support',form(id()))).status,403);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM support_reports').first('n'),0);
  assert.equal(await db.prepare('SELECT collect_after FROM voice_object_cleanup WHERE object_key=?').bind(uploaded).first('collect_after'),0);
  store.delete=remove;await sweepVoiceObjects(env);assert.equal(await store.head(uploaded),null);
});

test('work materials keep published records, validate breakage and restrict deletion to the owner',async t=>{
  const {request,ok,db}=await fixture(t);
  const duties={id:id(),kind:'duties',title:'Открытие смены',duties:'Проверить рабочее место'};
  const broken={id:id(),kind:'breakage',branch:'kirova',title:'Чашка',quantity:2};
  assert.equal((await request('peer','work-materials',duties)).status,403);
  await ok('lead','work-materials',duties);await ok('lead','work-materials',duties);
  assert.equal((await ok('peer','work-materials?kind=duties')).entries[0].body,duties.duties);
  for(const extra of [{quantity:0},{quantity:0.5},{branch:'missing'}])assert.equal((await request('peer','work-materials',{...broken,...extra})).status,400);
  await ok('peer','work-materials',broken);
  const records=await ok('lead','work-materials?kind=breakage');assert.equal(records.entries[0].author_name,'Иванова Мария Сергеевна');
  for(const [entry,actor] of [[duties,'lead'],[broken,'peer']]){
    const remove={id:entry.id,kind:entry.kind,remove:true};
    assert.equal((await request(actor,'work-materials',remove)).status,403);await ok('owner','work-materials',remove);
    assert.equal((await ok(actor,'work-materials?kind='+entry.kind)).entries.length,0);
  }
  assert.equal((await request('pending','work-materials?kind=duties')).status,403);
  const lesson={id:id(),kind:'training',day:'2026-12-04',area:'bar',title:'Открытие',body:'Дежурная проверка',files:[]};
  await ok('lead','entry/begin',lesson);await ok('lead','entry/publish',{id:lesson.id});
  assert.equal((await request('lead','entry/remove',{id:lesson.id})).status,403);
  assert.equal((await db.prepare('SELECT status FROM board_entries WHERE id=?').bind(lesson.id).first()).status,'ready');
  await ok('owner','entry/remove',{id:lesson.id});
  const guide={id:id(),area:'all',kind:'guide',title:'Инструкция',steps:'Пример'};
  await ok('lead','material',guide);
  const manager=(await ok('owner','state')).role_catalog.manager;
  const withoutDelete=await ok('owner','role/profile',{...manager,permissions:manager.permissions.filter(key=>key!=='materials.delete'),permission_matrix:2});
  assert.equal((await request('lead','material/remove',{id:guide.id,version:1})).status,403);
  await ok('owner','role/profile',{...manager,version:withoutDelete.version,permission_matrix:2});
  assert.equal((await request('owner','material/remove',{id:guide.id,version:9})).status,409);
  await ok('lead','material/remove',{id:guide.id,version:1});
  assert.equal((await db.prepare('SELECT 1 FROM materials WHERE id=?').bind(guide.id).first()),null);
});

test('only the owner, manager and chefs write materials and duties after direct requests and access revocation',async t=>{
  const {request,ok,db}=await fixture(t);
  async function join(actor,role){
    await ok(actor,'format/choose',{...registrationDetails(actor+'@desk.test'),format:'brew',role:'barista'});
    await approveFixture(db,actor);
    await db.prepare('UPDATE members SET role=? WHERE id=?').bind(role,actor).run();
  }
  await join('bar','barChef');await join('kitchen','kitchenChef');
  const card=(area,title)=>({id:id(),area,kind:'guide',title,steps:'Синтетическая инструкция'});
  const duty=title=>({id:id(),kind:'duties',title,duties:'Синтетические обязанности'});
  const cards={};
  for(const [actor,area] of [['owner','all'],['lead','all'],['bar','bar'],['kitchen','kitchen']]){
    const draft=card(area,'Материал '+actor);cards[actor]=draft;
    await ok(actor,'material',draft);
    await ok(actor,'material',{...draft,edit:true,version:1,title:draft.title+' · изменён',steps:'Обновлённая инструкция'});
    await ok(actor,'work-materials',duty('Должностная '+actor));
  }
  const readable=await ok('peer','state');
  for(const draft of Object.values(cards))assert(readable.materials.some(item=>item.id===draft.id&&item.version===2));
  assert.equal((await ok('peer','work-materials?kind=duties')).entries.length,4);
  const original=(await ok('peer','work-materials?kind=duties')).entries[0];
  let previous=original.revision;
  for(const actor of ['owner','lead','bar','kitchen']){
    const edit={id:original.id,kind:'duties',previous,edit_id:id(),title:'Обновление '+actor,duties:'Текст после правки'};
    await ok(actor,'work-materials',edit);await ok(actor,'work-materials',edit);
    assert.equal((await request(actor,'work-materials',{...edit,edit_id:id(),duties:'Старая правка'})).status,409);
    previous=edit.edit_id;
  }
  const last=(await ok('peer','work-materials?kind=duties')).entries.find(r=>r.id===original.id);
  assert.equal(last.title,'Обновление kitchen');assert.equal(last.revision,previous);assert.equal(last.author_name,original.author_name);
  for(const actor of ['peer','other','tech'])assert.equal((await request(actor,'work-materials',{kind:'duties',id:original.id,title:'Чужое',duties:'Текст',edit_id:id(),previous})).status,403);


  for(const [actor,area,other] of [['bar','kitchen','kitchen'],['kitchen','bar','bar']]){
    assert.equal((await request(actor,'material',card(area,'Чужой отдел'))).status,403);
    assert.equal((await request(actor,'material',{...cards[other],edit:true,version:2,title:'Чужая правка'})).status,403);
  }
  const custom='custom:'+id();
  await join('custom','cook');
  await ok('owner','role/profile',{id:custom,title:'Произвольное руководство',area:'all',lead:true,permissions:['materials.manage','tasks.manage'],version:0});
  await ok('owner','role',{id:'custom',role:custom});
  for(const actor of ['peer','other','tech','custom','pending']){
    assert.equal((await request(actor,'material',card('all','Прямой запрос без права'))).status,403,actor);
    assert.equal((await request(actor,'work-materials',duty('Прямой запрос без права'))).status,403,actor);
  }

  const profile=(await ok('owner','state')).role_catalog.barChef;
  const revoked=await ok('owner','role/profile',{...profile,permissions:profile.permissions.filter(key=>key!=='materials.manage')});
  assert.equal((await request('bar','material',card('bar','Форма после отзыва функции'))).status,403);
  await ok('bar','work-materials',duty('Должностные не зависят от функции материалов'));
  await ok('owner','role/profile',{...profile,version:revoked.version,permission_matrix:2});
  await ok('owner','role',{id:'bar',role:'cook'});
  assert.equal((await request('bar','material',{...cards.bar,edit:true,version:2,title:'Старая открытая форма'})).status,403);
  assert.equal((await request('bar','work-materials',duty('Старая открытая форма'))).status,403);

  await ok('lead','material/remove',{id:cards.lead.id,version:2});
});

test('sous chef manages only kitchen guides and checklists with guarded versioned deletion',async t=>{
  const {request,ok,db}=await fixture(t);
  async function join(actor,role){
    await ok(actor,'format/choose',{...registrationDetails(actor+'@desk.test'),format:'brew',role:'barista'});
    await approveFixture(db,actor);
    await db.prepare('UPDATE members SET role=? WHERE id=?').bind(role,actor).run();
  }
  await join('sous','cook');await ok('owner','role',{id:'sous',role:'sousChef'});
  await join('bar','barChef');await join('kitchen','kitchenChef');
  const make=(kind,area='kitchen')=>({id:id(),area,kind,title:'Синтетический '+kind,steps:'Проверить рабочее место'});
  const cards={};
  for(const kind of ['guide','checklist']){
    const draft=make(kind);cards[kind]=draft;
    assert.deepEqual(await ok('sous','material',draft),{id:draft.id,version:1});
    assert.deepEqual(await ok('sous','material',draft),{id:draft.id,version:1});
    const edit={...draft,edit:true,version:1,title:draft.title+' · обновлён',steps:'Новая синтетическая редакция'};
    assert.deepEqual(await ok('sous','material',edit),{id:draft.id,version:2});
    assert.equal((await request('sous','material',edit)).status,409);
    assert.equal((await db.prepare('SELECT title FROM materials WHERE id=?').bind(draft.id).first('title')),edit.title);
  }
  const guide=cards.guide,checklist=cards.checklist;
  const note=make('note');await ok('owner','material',note);
  assert.equal((await request('sous','material',make('note'))).status,403);
  assert.equal((await request('sous','material',{...guide,edit:true,version:2,kind:'note'})).status,403);
  assert.equal((await request('sous','material',{...note,edit:true,version:1,title:'Недоступное изменение'})).status,403);
  assert.equal((await request('sous','material/remove',{id:note.id,version:1})).status,403);
  assert.equal((await db.prepare('SELECT kind FROM materials WHERE id=?').bind(guide.id).first('kind')),'guide');
  assert.equal((await db.prepare('SELECT title FROM materials WHERE id=?').bind(note.id).first('title')),note.title);
  for(const area of ['bar','all','service']){
    assert.equal((await request('sous','material',make('guide',area))).status,403,area);
    assert.equal((await request('sous','material',{...guide,edit:true,version:2,area})).status,403,area);
  }
  for(const area of ['all','service']){
    const other=make('guide',area);await ok('owner','material',other);
    assert.equal((await request('sous','material/remove',{id:other.id,version:1})).status,403,area);
  }
  const foreign=make('guide','bar');await ok('bar','material',foreign);
  assert.equal((await request('sous','material',{...foreign,edit:true,version:1,area:'kitchen'})).status,403);
  assert.equal((await request('sous','material/remove',{id:foreign.id,version:1})).status,403);
  for(const actor of ['bar','kitchen','peer'])assert.equal((await request(actor,'material/remove',{id:guide.id,version:2})).status,403,actor);
  assert.equal((await request('sous','work-materials',{id:id(),kind:'duties',title:'Недоступно',duties:'Чужая функция'})).status,403);
  assert.equal((await request('sous','entry/begin',{id:id(),kind:'training',day:'2026-12-13',area:'kitchen',title:'Недоступно',body:'Чужая функция',files:[]})).status,403);
  assert.equal((await request('sous','task',{id:id(),area:'kitchen'})).status,403);
  assert.equal((await request('sous','topic',{id:id(),title:'Недоступно',area:'kitchen'})).status,403);

  let profile=(await ok('owner','state')).role_catalog.sousChef;
  assert.equal(profile.title,'Су-шеф');assert.equal(profile.area,'kitchen');assert.equal(profile.lead,false);
  assert.deepEqual(profile.permissions,['invoices.upload','materials.manage','materials.delete']);
  for(const patch of [{area:'bar'},{area:'all'},{lead:true},{permissions:['invoices.upload','materials.manage','tasks.manage']},{permissions:['invoices.upload','materials.manage','training.publish']},{permissions:['invoices.upload','materials.manage','chat.mute']}]){
    assert.equal((await request('owner','role/profile',{...profile,...patch})).status,400,JSON.stringify(patch));
  }
  const revoked=await ok('owner','role/profile',{...profile,permissions:['invoices.upload'],permission_matrix:2});
  assert.equal((await request('sous','material',make('guide'))).status,403);
  assert.equal((await request('sous','material',{...guide,edit:true,version:2})).status,403);
  assert.equal((await request('sous','material/remove',{id:guide.id,version:2})).status,403);
  await ok('owner','role/profile',{...profile,version:revoked.version,permission_matrix:2});
  await ok('owner','role',{id:'sous',role:'cook'});
  assert.equal((await request('sous','material',{...guide,edit:true,version:2})).status,403);
  assert.equal((await request('sous','material/remove',{id:guide.id,version:2})).status,403);
  await ok('owner','role',{id:'sous',role:'sousChef'});

  const task=id(),message=id(),media=id(),selection=JSON.stringify([{source:'team',id:guide.id},{source:'team',id:checklist.id}]);
  await db.prepare("INSERT INTO tasks(id,title,details,area,audience,start_date,time,repeat_mode,updated_at,version,sample,material_id) VALUES(?,'Связанная задача','','kitchen','everyone','2026-12-13','08:00','once',1,1,0,?)").bind(task,guide.id).run();
  await db.prepare("INSERT INTO messages(topic_id,author,body,created_at,token,material_id) VALUES('bar','sous','Связанное сообщение',1,?,?)").bind(message,guide.id).run();
  await db.prepare("INSERT INTO home_material_selections(workspace,selection,version) VALUES('brew',?,2)").bind(selection).run();
  await db.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature) VALUES(?,'guide-media','kitchen',?,'2026-12-13','Связанное медиа','','sous',1,'ready','')").bind(media,guide.id).run();

  const batch=db.batch;let revokeDuringDelete=true;
  db.batch=async statements=>{
    if(revokeDuringDelete){
      revokeDuringDelete=false;
      await db.prepare("UPDATE role_profiles SET permissions='[\"invoices.upload\"]',version=version+1 WHERE id='sousChef'").run();
    }
    return batch(statements);
  };
  try{assert.equal((await request('sous','material/remove',{id:guide.id,version:2})).status,403);}
  finally{db.batch=batch;}
  assert(await db.prepare('SELECT 1 FROM materials WHERE id=?').bind(guide.id).first());
  assert.equal((await db.prepare('SELECT material_id FROM tasks WHERE id=?').bind(task).first('material_id')),guide.id);
  profile=(await ok('owner','state')).role_catalog.sousChef;
  await ok('owner','role/profile',{...profile,permissions:['invoices.upload','materials.manage','materials.delete'],permission_matrix:2});

  assert.equal((await request('sous','material/remove',{id:guide.id,version:9})).status,409);
  assert.deepEqual(await ok('sous','material/remove',{id:guide.id,version:2}),{id:guide.id});
  assert.equal((await request('sous','material/remove',{id:guide.id,version:2})).status,409);
  assert.equal((await db.prepare('SELECT 1 FROM materials WHERE id=?').bind(guide.id).first()),null);
  assert.equal((await db.prepare('SELECT material_id FROM tasks WHERE id=?').bind(task).first('material_id')),null);
  assert.equal((await db.prepare('SELECT material_id FROM messages WHERE token=?').bind(message).first('material_id')),null);
  assert.equal((await db.prepare('SELECT status FROM board_entries WHERE id=?').bind(media).first('status')),'discarded');
  const home=await db.prepare("SELECT selection,version FROM home_material_selections WHERE workspace='brew'").first();
  assert.deepEqual(JSON.parse(home.selection),[null,{source:'team',id:checklist.id}]);assert.equal(home.version,3);
  assert.deepEqual(await ok('sous','material/remove',{id:checklist.id,version:2}),{id:checklist.id});
  assert.equal((await db.prepare('SELECT 1 FROM materials WHERE id=?').bind(checklist.id).first()),null);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});

test('bot mentions and replies follow the room grant; personal pin and mute affect only that user',async t=>{
  const {request,ok,db}=await fixture(t);
  const grant=id(),token='okb_'+Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const digest=createHash('sha256').update(token).digest('hex');
  await ok('owner','grants/request',{id:grant,name:'Помощник',channel:'api',days:7,account:'lead',scopes:['chat.write','chat.read','chat.lead.read']});
  await ok('owner','grants/claim',{id:grant,digest});
  const bot=(tool,args)=>request(null,'assistant/run',{tool,arguments:args},{'X-Okta-Token':token});
  const room=(await ok('lead','topic',{id:id(),kind:'lead',title:'Планирование',area:'all'})).id;
  const thread=await ok('lead','thread?id='+room);
  const identity=thread.moderation.bots[0];assert.equal(identity.id,'assistant/'+grant);
  const post=await bot('post_message',{topic:room,text:'План готов',request_id:id()});assert.equal(post.status,200);
  const seq=(await post.json()).seq;
  const message={topic_id:room,token:id(),reply_to:seq,body:'@'+identity.name+' принято',mentions:[{id:identity.id,label:identity.name,start:0}]};
  const staffReply=await ok('lead','message',message);assert.equal((await ok('lead','message',message)).seq,staffReply.seq);
  const messages=(await (await bot('lead_messages',{topic:room})).json()).messages;
  assert.equal(messages.at(-1).reply_to,seq);assert.equal(messages.at(-1).mentioned_me,true);
  assert.deepEqual(messages.at(-1).mentions,message.mentions);
  const plain={topic:'bar',text:'Общий чат',request_id:id()};
  assert.equal((await bot('post_message',plain)).status,200);
  const wrong={...message,topic_id:'bar',token:id()};assert.equal((await request('lead','message',wrong)).status,404);
  await ok('peer','topic/preference',{topic:'bar',flag:'pinned',enabled:true});
  await ok('peer','topic/preference',{topic:'bar',flag:'muted',enabled:true});
  const list=(await ok('peer','state')).topics;assert.equal(list[0].id,'bar');assert.equal(list[0].muted,true);
  assert.equal((await ok('lead','state')).topics.find(t=>t.id==='bar').personal_pinned,false);
  const seq2=(await ok('lead','message',{topic_id:'bar',token:id(),body:'Обновление'})).seq;
  assert.equal(await db.prepare('SELECT 1 FROM message_mentions WHERE message_seq=? AND member_id=?').bind(seq2,'peer').first(),null);
  const mentioned=await ok('lead','message',{topic_id:'bar',token:id(),body:'@peer проверка',mentions:[{id:'peer',label:'peer',start:0}]});
  assert.equal(await db.prepare('SELECT kind FROM message_mentions WHERE message_seq=? AND member_id=?').bind(mentioned.seq,'peer').first('kind'),'mention');
  await ok('peer','topic/preference',{topic:'bar',flag:'muted',enabled:false});
  const seq3=(await ok('lead','message',{topic_id:'bar',token:id(),body:'Ещё одно'})).seq;
  assert(await db.prepare('SELECT 1 FROM message_mentions WHERE message_seq=? AND member_id=?').bind(seq3,'peer').first());
  await ok('owner','grants/revoke',{id:grant});
  assert.equal((await request('lead','message',{...message,token:id()})).status,400);
  assert.equal((await request('peer','topic/removal?id='+room)).status,403);
  const info=await ok('lead','topic/removal?id='+room);await ok('lead','topic/remove',{id:room,confirm:room,through_seq:info.through_seq});
  assert.equal((await request('lead','thread?id='+room)).status,404);
  assert.equal((await request('peer','topic/archive-news',{id:'announcements',archived:true})).status,403);
  await ok('lead','topic/archive-news',{id:'announcements',archived:true});
  assert.equal((await ok('peer','state')).topics.find(t=>t.id==='announcements').archived,true);
  await ok('lead','topic/archive-news',{id:'announcements',archived:false});
});

test('private groups isolate the roster and messages and allow the creator to invite another colleague',async t=>{
  const {ok,request,db}=await fixture(t);
  const payload={id:id(),title:'Новая группа',members:['lead']};
  const group=await ok('peer','direct/group',payload);
  assert.deepEqual(group,await ok('peer','direct/group',payload));
  const room=async actor=>(await ok(actor,'state')).rooms.find(r=>r.id===group.id);
  assert.deepEqual(new Set((await room('lead')).group_members),new Set(['lead','peer']));
  assert.equal(await room('owner'),undefined);
  assert.equal((await request('owner','thread?id='+group.id)).status,404);
  assert.equal((await request('lead','direct/group-invite',{id:group.id,members:['owner']})).status,403);
  const sent=await ok('peer','message',{token:id(),topic_id:group.id,body:'Обсудим смену'});
  const feed=await ok('lead','thread?id='+group.id);
  assert(feed.messages.some(m=>m.seq===sent.seq));
  await ok('peer','direct/group-invite',{id:group.id,members:['owner']});
  assert((await room('owner')).group_members.includes('owner'));
  await ok('peer','direct/group-invite',{id:group.id,members:['fest']});
  assert.deepEqual((await ok('fest','thread?id='+group.id)).messages.map(m=>m.seq),[sent.seq]);
  const readOnly=await ok('other','direct/group',{...payload,id:id()});
  assert.equal((await request('other','message',{token:id(),topic_id:readOnly.id,body:'Текст'})).status,403);
  assert.equal((await request('pending','direct/group',{...payload,id:id()})).status,403);
  const count=async member=>db.prepare("SELECT COUNT(*) n FROM settings WHERE id>='private-group/'||hex(?)||'/' AND id<'private-group/'||hex(?)||'0'").bind(member,member).first('n');
  assert.equal(await count('other'),1);
  const own=await request('owner','account/delete',{id:'other',confirm:true},{Origin:'https://desk.test'});
  assert.equal(own.status,200,await own.clone().text());
  assert.equal(await count('other'),0);
  assert((await count('lead'))>=1);
});
test('profile avatars are versioned, visible only to colleagues and retained in an inaccessible account archive',async t=>{
  const {db,env,request,ok}=await fixture(t),entry='avatar:profile:other',path='avatar/profile?id=other';
  assert.equal((await request('other','avatar',{kind:'profile',version:0})).status,415);
  assert.equal((await request('other','avatar',avatarForm('profile',0,sample,'image/png','peer'))).status,403);
  assert.equal((await request('other','avatar',avatarForm('profile',0,Buffer.from('not a png')))).status,415);
  assert.equal((await request('other','avatar',avatarForm('profile',0,sample,'image/gif'))).status,415);
  const initial=await Promise.all([ok('other','avatar',avatarForm('profile',0)),ok('other','avatar',avatarForm('profile',0))]);
  assert.deepEqual(initial,[{version:1},{version:1}]);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM board_uploads WHERE entry_id=?').bind(entry).first('n'),1);
  const firstKey=await db.prepare('SELECT object_key FROM board_uploads WHERE entry_id=?').bind(entry).first('object_key');
  assert.deepEqual(await ok('other','avatar',avatarForm('profile',0)),{version:1});
  assert.equal(await db.prepare('SELECT object_key FROM board_uploads WHERE entry_id=?').bind(entry).first('object_key'),firstKey);
  for(const actor of ['other','peer','lead','owner']){
    const res=await request(actor,path);assert.equal(res.status,200,actor+': '+await res.clone().text());
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),sample);assert.match(res.headers.get('Cache-Control'),/no-store/);
    const head=await request(actor,path,undefined,{},'HEAD');assert.equal(head.status,200);assert.equal(await head.text(),'');
  }
  for(const actor of ['fest','tech2'])assert.equal((await request(actor,path)).status,404);
  assert.equal((await request(null,path)).status,401);assert.equal((await request('pending',path)).status,403);
  assert.equal((await request('peer','avatar/profile?id=peer')).status,404);
  let viewer=(await ok('other','state')).viewer;assert.equal(viewer.avatar_version,1);assert.equal(viewer.avatar_revision,1);
  assert.equal((await ok('peer','state')).members.find(m=>m.id==='other').avatar_version,1);
  assert.equal((await ok('owner','account/owner-directory')).members.find(m=>m.id==='other').avatar_version,1);
  await ok('owner','role',{id:'other',role:'barista'});
  const profileBefore=await ok('owner','account/staff-profile?id=other');assert.equal(profileBefore.person.avatar_version,1);
  const direct=await ok('other','direct',{person_id:'peer'}),sent=await ok('other','message',{topic_id:direct.id,body:'Проверка фотографии',token:id()});
  const room=(await ok('peer','state')).rooms.find(r=>r.id===direct.id);assert.equal(room.peer_id,'other');assert.equal(room.peer_avatar_version,1);
  assert.equal((await ok('peer','thread?id='+direct.id)).messages.find(m=>m.seq===sent.seq).avatar_version,1);
  assert.equal((await ok('lead','chat/moderation?topic_id=bar')).members.find(m=>m.id==='other').avatar_version,1);

  const put=env.BUCKET.put.bind(env.BUCKET),keys=[];let arrivals=0,release;
  const both=new Promise(resolve=>{release=resolve;});
  env.BUCKET.put=async(key,...args)=>{keys.push(key);const result=await put(key,...args);if(++arrivals===2)release();await both;return result;};
  let replaced;
  try{replaced=await Promise.all([request('other','avatar',avatarForm('profile',1,replacement)),request('other','avatar',avatarForm('profile',1,replacement))]);}
  finally{env.BUCKET.put=put;}
  assert.deepEqual(replaced.map(r=>r.status),[200,200]);assert.equal(keys.length,2);
  const secondKey=await db.prepare('SELECT object_key FROM board_uploads WHERE entry_id=?').bind(entry).first('object_key');
  assert(keys.includes(secondKey));assert.equal(await env.BUCKET.head(firstKey),null);
  for(const key of keys)assert.equal(await env.BUCKET.head(key)!==null,key===secondKey);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM board_uploads WHERE entry_id=?').bind(entry).first('n'),1);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup').first('n'),0);
  assert.deepEqual(await ok('other','avatar',avatarForm('profile',1,replacement)),{version:2});
  assert.equal((await request('other','avatar',avatarForm('profile',1,sample))).status,409);
  assert.equal((await ok('owner','account/staff-profile?id=other')).person.revision,profileBefore.person.revision);
  let response=await request('peer',path);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),replacement);

  assert.deepEqual(await ok('other','avatar',avatarForm('profile',2,null,'image/png',null,true)),{version:3});
  assert.deepEqual(await ok('other','avatar',avatarForm('profile',2,null,'image/png',null,true)),{version:3});
  assert.equal(await env.BUCKET.head(secondKey),null);assert.equal((await request('peer',path)).status,404);
  viewer=(await ok('other','state')).viewer;assert.equal(viewer.avatar_version,null);assert.equal(viewer.avatar_revision,3);
  assert.equal((await ok('owner','account/staff-profile?id=other')).person.revision,profileBefore.person.revision);
  assert.deepEqual(await ok('other','avatar',avatarForm('profile',3)),{version:4});
  const finalKey=await db.prepare('SELECT object_key FROM board_uploads WHERE entry_id=?').bind(entry).first('object_key');
  assert.notEqual(finalKey,secondKey);assert.notEqual(await env.BUCKET.head(finalKey),null);
  const removed=await request('owner','account/delete',{id:'other',confirm:true},{Origin:'https://desk.test'});
  assert.equal(removed.status,200,await removed.clone().text());assert.notEqual(await env.BUCKET.head(finalKey),null);
  assert.equal((await request('owner',path)).status,404);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM board_entries WHERE id=?').bind(entry).first('n'),1);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM board_uploads WHERE entry_id=?').bind(entry).first('n'),1);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM file_inspections WHERE object_key=?').bind(finalKey).first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup WHERE object_key=?').bind(finalKey).first('n'),0);
  assert.equal((await request('owner','account/staff-profile?id=other')).status,404);
});
test('only a private group creator changes its avatar and deletion preserves it on conflicts but cleans it on success',async t=>{
  const {db,env,request,ok}=await fixture(t);
  const created=await ok('peer','direct/group',{id:id(),title:'Группа с фотографией',members:['lead']}),entry='avatar:group:'+created.id,path='avatar/group?id='+created.id;
  assert.equal((await request('lead','avatar',avatarForm('group',0,sample,'image/png',created.id))).status,403);
  for(const actor of ['other','owner'])assert.equal((await request(actor,'avatar',avatarForm('group',0,sample,'image/png',created.id))).status,404);
  assert.deepEqual(await ok('peer','avatar',avatarForm('group',0,sample,'image/png',created.id)),{version:1});
  for(const actor of ['peer','lead'])assert.equal((await request(actor,path)).status,200);
  for(const actor of ['other','owner'])assert.equal((await request(actor,path)).status,404);
  for(const actor of ['peer','lead']){
    const room=(await ok(actor,'state')).rooms.find(r=>r.id===created.id);
    assert.equal(room.avatar_version,1);assert.equal(room.avatar_revision,1);assert.equal(room.group_creator,'peer');
  }
  const first=await ok('peer','message',{topic_id:created.id,body:'Первое сообщение',token:id()});
  const removal=await ok('peer','topic/removal?id='+created.id);assert.equal(removal.through_seq,first.seq);
  const key=await db.prepare('SELECT object_key FROM board_uploads WHERE entry_id=?').bind(entry).first('object_key');
  assert.notEqual(await db.prepare('SELECT 1 FROM file_inspections WHERE object_key=?').bind(key).first(),null);
  await ok('lead','message',{topic_id:created.id,body:'Новое сообщение',token:id()});
  assert.equal((await request('peer','topic/remove',{id:created.id,confirm:created.id,through_seq:removal.through_seq})).status,409);
  assert.notEqual(await env.BUCKET.head(key),null);assert.notEqual(await db.prepare('SELECT 1 FROM board_entries WHERE id=?').bind(entry).first(),null);
  assert.notEqual(await db.prepare('SELECT 1 FROM file_inspections WHERE object_key=?').bind(key).first(),null);
  assert.equal((await ok('peer','state')).rooms.find(r=>r.id===created.id).avatar_version,1);
  const current=await ok('peer','topic/removal?id='+created.id);
  await ok('peer','topic/remove',{id:created.id,confirm:created.id,through_seq:current.through_seq});
  await ok('peer','topic/remove',{id:created.id,confirm:created.id,through_seq:current.through_seq});
  const cleanupState={entry:await db.prepare('SELECT * FROM board_entries WHERE id=?').bind(entry).first(),uploads:await db.prepare('SELECT * FROM board_uploads WHERE entry_id=?').bind(entry).all(),cleanup:await db.prepare('SELECT * FROM voice_object_cleanup WHERE object_key=?').bind(key).first()};
  assert.equal(await env.BUCKET.head(key),null,JSON.stringify(cleanupState));assert.equal(cleanupState.entry,null);
  assert.equal(cleanupState.uploads.results.length,0);
  assert.equal(await db.prepare('SELECT 1 FROM file_inspections WHERE object_key=?').bind(key).first(),null);
  assert.equal(await db.prepare('SELECT 1 FROM voice_object_cleanup WHERE object_key=?').bind(key).first(),null);
  assert.equal((await request('peer',path)).status,404);assert(!(await ok('peer','state')).rooms.some(r=>r.id===created.id));
});
test('receipts, breakage and batch initial inventory survive replay without partial writes',async t=>{
  const {ok,request}=await fixture(t),route='work-materials';
  const base={kind:'breakage',branch:'kirova'};
  const initial={...base,id:id(),items:[{title:'Чашка',quantity:12},{title:'Блюдце',quantity:5}]};
  await ok('lead',route,initial);await ok('lead',route,initial);
  const collision={...initial,id:id(),items:[{title:'Блюдце',quantity:8},{title:'Кружка',quantity:4}]};
  assert.equal((await request('lead',route,collision)).status,409);
  const receipt={...base,receipt:true,id:id(),title:'Чашка',quantity:4};
  assert.equal((await request('peer',route,receipt)).status,403);
  await Promise.all([ok('lead',route,receipt),ok('lead',route,receipt)]);
  await ok('other',route,{...base,id:id(),title:'Чашка',quantity:1});
  const result=await ok('peer',route+'?kind=breakage');
  assert.equal(result.stock.find(r=>r.title==='Чашка').quantity,16);
  assert.equal(result.stock.find(r=>r.title==='Чашка').broken,1);
  assert.equal(result.stock.some(r=>r.title==='Кружка'),false);
  assert.equal(result.entries.filter(r=>r.kind==='dish-receipt').length,1);
  const stale={...base,id:id(),set_stock:true,version:1,broken:1,received:0,title:'Чашка',quantity:2};
  assert.equal((await request('owner',route,stale)).status,409);
});
test('private schedule source accepts versioned owner updates and retains the exact link only for that owner',async t=>{
  const {ok,request}=await fixture(t);
  const a={url:'https://docs.google.com/spreadsheets/d/synthetic-regional-schedule/edit',version:0};
  assert.equal((await request('lead','schedule/source')).status,403);
  assert.equal((await request('peer','schedule/source',a)).status,403);
  assert.deepEqual(await ok('owner','schedule/source'),{url:'',version:0});
  assert.equal((await ok('owner','schedule/source',a)).version,1);
  assert.deepEqual(await ok('owner','schedule/source',a),await ok('owner','schedule/source'));
  assert.equal((await request('owner','schedule/source',{...a,url:a.url.replace('regional','different')})).status,409);
});
test('approved department leaders attach inspected photos to a published guide and a removed guide stops serving them',async t=>{
  const {ok,request,env}=await fixture(t);
  await ok('owner','role',{id:'lead',role:'barChef'});
  const g=await ok('lead','material',{id:id(),title:'Уход за стойкой',summary:'',area:'bar',kind:'guide',steps:'Очистить поверхность'});
  const f=id(),e=id(),begin={id:e,material:g.id,action:'begin',files:[{id:f,name:'example.png',mime:'image/png',size:sample.length}]};
  const media='material/media?id='+g.id;
  assert.equal((await request('peer','material/media',begin)).status,403);
  await ok('lead','material/media',begin);
  const headers={'oai-authenticated-user-id':'lead','oai-authenticated-user-email':'lead@desk.test','content-type':'application/octet-stream'};
  const upload=await handleApi(new Request('https://desk.test/api/entry/upload?id='+f,{method:'PUT',headers,body:sample}),env);
  assert.equal(upload.status,200,await upload.clone().text());
  assert.equal((await ok('peer',media)).files.length,0);
  await ok('lead','material/media',{id:e,material:g.id,action:'publish'});
  assert.equal((await ok('peer',media)).files[0].id,f);
  assert.equal((await request('peer','media-preview?id='+f)).status,200);
  assert.equal((await request('peer','attachment?id='+f)).status,403);
  await ok('owner','material/remove',{id:g.id,version:1});
  assert.equal((await request('peer','media-preview?id='+f)).status,404);
});
test('a manager and each department chef can publish photos and videos in lessons and guides',async t=>{
  const {ok,request,env}=await fixture(t);
  const {mp4}=await import('./media-samples.mjs');
  const headers={'oai-authenticated-user-id':'lead','oai-authenticated-user-email':'lead@desk.test','content-type':'application/octet-stream'};
  for(const [role,area] of [['manager','bar'],['barChef','bar'],['kitchenChef','kitchen']]){
    await ok('owner','role',{id:'lead',role});
    const guide=await ok('lead','material',{id:id(),title:'Инструкция по смене',summary:'',area,kind:'guide',steps:'Сверьте материалы'});
    for(const kind of ['training','guide']){
      const entry=id(),files=[{id:id(),name:'sample.png',mime:'image/png',size:sample.length},{id:id(),name:'sample.mp4',mime:'video/mp4',size:mp4.length}];
      if(kind==='guide')await ok('lead','material/media',{id:entry,material:guide.id,action:'begin',files});
      else await ok('lead','entry/begin',{id:entry,kind,area,day:'2026-12-05',title:'Материалы смены',body:'',files});
      for(const [index,file] of files.entries()){
        const response=await handleApi(new Request('https://desk.test/api/entry/upload?id='+file.id,{method:'PUT',headers,body:index===0?sample:mp4}),env);
        assert.equal(response.status,200,await response.clone().text());
      }
      if(kind==='guide')await ok('lead','material/media',{id:entry,material:guide.id,action:'publish'});
      else await ok('lead','entry/publish',{id:entry});
      for(const file of files)assert.equal((await request('peer','media-preview?id='+file.id)).status,200);
    }
  }
});
test('a job display group changes only its label and existing clients retain the classification',async t=>{
  const {ok,request}=await fixture(t);
  const role=(await ok('owner','state')).role_catalog.cook;
  const saved=await ok('owner','role/profile',{...role,display_group:'top'});
  const next=(await ok('owner','state')).role_catalog.cook;
  assert.equal(next.display_group,'top');assert.equal(next.lead,false);
  assert.deepEqual(next.permissions.sort(),role.permissions.sort());
  assert.equal((await request('peer','warehouses',{id:'prep',version:0,url:''})).status,403);
  const {display_group,...legacy}=next;
  await ok('owner','role/profile',{...legacy,version:saved.version});
  assert.equal((await ok('owner','state')).role_catalog.cook.display_group,'top');
});

test('custom stickers are private uploads, idempotent messages and remain readable after palette removal',async t=>{
  const {db,request,ok}=await fixture(t),stickerId=id(),body='[[sticker:custom:'+stickerId+']]';
  const uploaded=await Promise.all([ok('peer','sticker',customStickerForm(stickerId)),ok('peer','sticker',customStickerForm(stickerId))]);
  assert.deepEqual(uploaded[0],uploaded[1]);assert.equal(uploaded[0].id,stickerId);assert.match(uploaded[0].src,/^\/api\/sticker\?id=/);
  assert.deepEqual(await ok('peer','sticker',customStickerForm(stickerId)),uploaded[0]);
  assert.deepEqual((await ok('peer','stickers')).stickers,[uploaded[0]]);assert.deepEqual((await ok('owner','stickers')).stickers,[]);
  assert.equal((await request('peer','sticker',customStickerForm(stickerId,'Другое'))).status,409);
  assert.equal((await request('other','sticker',customStickerForm(id()))).status,403);
  assert.equal((await request('peer','sticker',customStickerForm(id(),'GIF',sample,'image/gif'))).status,415);
  assert.equal((await request('peer','sticker',customStickerForm(id(),'Повреждён',Buffer.from('not a png')))).status,415);
  assert.equal((await request('peer','sticker',customStickerForm(id(),'Большой',new Uint8Array(1024*1024+1)))).status,413);
  for(const [actor,status] of [[null,401],['pending',403],['owner',404]])assert.equal((await request(actor,'sticker?id='+stickerId)).status,status);

  const topic=await ok('peer','direct',{person_id:'owner'}),message={topic_id:topic.id,token:id(),body,mentions:[],material_id:null};
  assert.equal((await request('owner','message',{...message,token:id()})).status,409);
  const sent=await ok('peer','message',message);
  let page=await ok('owner','thread?id='+encodeURIComponent(topic.id));
  const stored=page.messages.find(item=>item.seq===sent.seq);
  assert.equal(stored.body,body);assert.equal(stored.sticker.label,'Тестовый стикер');assert.match(stored.sticker.src,new RegExp('message='+sent.seq));
  const imageRoute=stored.sticker.src.slice(5),response=await request('owner',imageRoute);
  assert.equal(response.status,200,await response.clone().text());assert.deepEqual(Buffer.from(await response.arrayBuffer()),sample);
  const head=await request('owner',imageRoute,undefined,{},'HEAD');assert.equal(head.status,200);assert.equal(head.headers.get('Content-Length'),String(sample.length));
  assert.equal((await request('owner','sticker?id='+stickerId)).status,404);
  assert.equal((await request('tech',imageRoute)).status,404);

  assert.deepEqual(await ok('peer','sticker/remove',{id:stickerId}),{id:stickerId,removed:true});
  assert.deepEqual(await ok('peer','sticker/remove',{id:stickerId}),{id:stickerId,removed:true});
  assert.deepEqual((await ok('peer','stickers')).stickers,[]);
  assert.equal((await request('peer','message',{...message,token:id()})).status,409);
  assert.deepEqual(await ok('peer','message',message),sent);
  assert.equal((await request('owner',imageRoute)).status,200);
  page=await ok('owner','thread?id='+encodeURIComponent(topic.id));
  assert.equal(page.messages.find(item=>item.seq===sent.seq).sticker.label,'Тестовый стикер');

  const extra=id();
  await db.batch(Array.from({length:50},(_,index)=>db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    VALUES(?,?, 'all','','',?,'','peer',?,'ready','','brew')`).bind('sticker:limit-'+index,'custom-sticker','Заполнитель',index)));
  assert.equal((await request('peer','sticker',customStickerForm(extra))).status,409);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM board_uploads WHERE id=?').bind(extra).first('n'),0);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM voice_object_cleanup WHERE object_key LIKE 'files/'||?||'/%'").bind(extra).first('n'),0);
});

test('an animated GIF sticker keeps its original bytes through idempotent upload, direct delivery and download',async t=>{
  const {request,ok}=await fixture(t),stickerId=id(),body='[[sticker:custom:'+stickerId+']]';
  const upload=()=>customStickerForm(stickerId,'Движущийся стикер',animatedSticker,'image/gif');
  const uploaded=await Promise.all([ok('peer','sticker',upload()),ok('peer','sticker',upload())]);
  assert.deepEqual(uploaded[0],uploaded[1]);assert.equal(uploaded[0].id,stickerId);
  assert.deepEqual(await ok('peer','sticker',upload()),uploaded[0]);
  assert.deepEqual((await ok('peer','stickers')).stickers,[uploaded[0]]);assert.deepEqual((await ok('owner','stickers')).stickers,[]);

  const topic=await ok('peer','direct',{person_id:'owner'}),message={topic_id:topic.id,token:id(),body,mentions:[],material_id:null};
  assert.equal((await request('owner','message',{...message,token:id()})).status,409);
  const sent=await ok('peer','message',message);assert.deepEqual(await ok('peer','message',message),sent);
  const stored=(await ok('owner','thread?id='+encodeURIComponent(topic.id))).messages.find(item=>item.seq===sent.seq);
  assert.equal(stored.sticker.label,'Движущийся стикер');assert.match(stored.sticker.src,new RegExp('message='+sent.seq));
  const imageRoute=stored.sticker.src.slice(5),response=await request('owner',imageRoute);
  assert.equal(response.status,200,await response.clone().text());assert.equal(response.headers.get('Content-Type'),'image/gif');
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');assert.deepEqual(Buffer.from(await response.arrayBuffer()),animatedSticker);
  assert.deepEqual(Buffer.from(await (await request('peer',imageRoute)).arrayBuffer()),animatedSticker);
  for(const [actor,status] of [[null,401],['pending',403],['tech',404],['other',404]])assert.equal((await request(actor,imageRoute)).status,status);
});

test('resolved Brew cards, private correspondence and every attachment are purged, with retry after storage outage',async t=>{
  const {purgeResolvedReports,pendingReportFiles}=await import('../src/server/support-retention.js');
  const {db,env,ok,request}=await reportFixture(t),closed=id(),open=id(),fest=id();
  const bundle=form(closed);bundle.set('operation',id());
  bundle.append('attachment',new Blob([replacement],{type:'image/png'}),'photo.png');
  bundle.append('attachment',new Blob([mp4],{type:'video/mp4'}),'screen.mp4');
  await ok('other','support?media=1',bundle);await ok('other','support',form(open));await ok('fest','support',form(fest));
  await ok('other','support/messages',{id:closed,token:id(),body:'Синтетическое уточнение'});
  await ok('tech','support/update',{id:closed,version:1,response:'Проверьте',status:'in_progress',request_confirmation:true});
  await ok('tech2','support/update',{id:fest,version:1,response:'Проверено',status:'resolved'});
  assert.equal(await purgeResolvedReports(env),0);
  const feedback={id:closed,version:2,accepted:true,feedback:''};await ok('other','support/feedback',feedback);
  const allKeys=await db.prepare("SELECT object_key FROM support_reports WHERE id=? UNION SELECT object_key FROM board_uploads WHERE entry_id='support-attachments:'||?").bind(closed,closed).all();
  const keys=allKeys.results.map(x=>x.object_key);assert.equal(keys.length,3);
  assert.equal((await ok('tech','support?status=resolved')).items.length,1);
  const broken={...env,BUCKET:{...env.BUCKET,delete:async()=>{throw Error('Synthetic outage');}}};
  await assert.rejects(purgeResolvedReports(broken),/Synthetic outage/);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM support_report_messages WHERE report_id=?').bind(closed).first('n'),0);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM board_entries WHERE id='support-attachments:'||?").bind(closed).first('n'),0);
  assert.equal(await pendingReportFiles(db),3);
  assert.deepEqual((await ok('tech','support?status=resolved')).cleanup,{pending_files:3});
  for(const key of keys)assert(await env.BUCKET.head(key));
  const replay=await ok('other','support/feedback',feedback);assert.equal(replay.status,'resolved');
  assert.equal((await request('peer','support/feedback',feedback)).status,404);
  assert.equal(await purgeResolvedReports(env),0);assert.equal(await pendingReportFiles(db),0);
  for(const key of keys)assert.equal(await env.BUCKET.head(key),null);
  for(const keep of [open,fest]){
    const record=await db.prepare('SELECT object_key FROM support_reports WHERE id=?').bind(keep).first();
    assert(record&&await env.BUCKET.head(record.object_key));
  }
  assert.equal((await ok('tech2','support?status=resolved')).items.length,1);
  assert.equal(await purgeResolvedReports(env),0);
});

test('a report reopened after cleanup selection keeps its conversation and files',async t=>{
  const {purgeResolvedReports}=await import('../src/server/support-retention.js');
  const {db,env,ok}=await reportFixture(t),ticket=id();
  await ok('other','support',form(ticket));
  await ok('tech','support/update',{id:ticket,version:1,response:'Проверьте',status:'in_progress',request_confirmation:true});
  await ok('other','support/feedback',{id:ticket,version:2,accepted:true,feedback:''});
  const scheduledDb={...db,batch:async statements=>{
    await ok('other','support/feedback',{id:ticket,version:3,accepted:false,reopen:true,feedback:'Есть замечание'});
    return db.batch(statements);
  }};
  assert.equal(await purgeResolvedReports({...env,DB:scheduledDb}),0);
  const kept=await db.prepare('SELECT status,object_key FROM support_reports WHERE id=?').bind(ticket).first();
  assert.equal(kept.status,'in_progress');assert(await env.BUCKET.head(kept.object_key));
});

test('owner-only custom kitchen document switches preserve existing role rights and stay scoped at current SQL revision',async t=>{
  const {db,ok,request}=await fixture(t);
  const role='custom:'+id(),rights=['tasks.manage','invoices.upload','materials.manage','materials.delete'];
  const profile={id:role,title:'Су-Шеф',area:'kitchen',lead:true,permissions:rights,material_reads:['recipes.kitchen','training.bar','training.kitchen'],participates:true,version:0,permission_matrix:2};
  // Legacy custom role existed before the built-in sousChef was introduced.
  await db.prepare('INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES(?,?,?,?,?,?,1)').bind(role,profile.title,profile.title.toLocaleLowerCase('ru'),'kitchen',1,JSON.stringify([...rights,'material-reads.v1',...profile.material_reads.map(key=>'read.'+key)])).run();
  await ok('owner','role',{id:'peer',role});
  assert.equal((await request('owner','role/profile',{...profile,id:'custom:'+id()})).status,409);
  const make=(kind='guide',area='kitchen')=>({id:id(),kind,area,title:'Документ кухни',steps:'Синтетическое содержимое'});
  assert.equal((await request('peer','material',make())).status,403);
  let current=(await ok('owner','state')).role_catalog[role];
  const enabled={...current,permissions:[...current.permissions,'kitchen-documents.manage','kitchen-documents.delete'],permission_matrix:2};
  assert.equal((await request('lead','role/profile',enabled)).status,403);
  await ok('owner','role/profile',enabled);
  const viewer=(await ok('peer','state')).viewer;
  assert(viewer.profile.permissions.includes('tasks.manage'));
  assert.deepEqual(viewer.profile.material_reads,profile.material_reads);
  for(const kind of ['guide','checklist']){
    const card=make(kind);await ok('peer','material',card);
    await ok('peer','material',{...card,edit:true,version:1,title:'Новая редакция'});
    await ok('peer','material/remove',{id:card.id,version:2});
  }
  for(const [kind,area] of [['note','kitchen'],['recipe','kitchen'],['guide','bar'],['guide','service'],['guide','all']])assert.equal((await request('peer','material',make(kind,area))).status,403);
  assert.equal((await request('peer','entry/begin',{id:id(),kind:'training',area:'kitchen',day:'2026-12-13',title:'Урок',body:'Текст',files:[]})).status,403);
  const foreign=make('guide','bar');await ok('owner','material',foreign);
  assert.equal((await request('peer','material/remove',{id:foreign.id,version:1})).status,403);
  current=(await ok('owner','state')).role_catalog[role];
  assert.equal((await request('lead','role/profile',{...current,area:'all',permission_matrix:2})).status,403);
  assert.equal((await request('owner','role/profile',{...current,material_reads:[],permission_matrix:2})).status,400);
  assert.equal((await request('lead','role/profile',{...current,permissions:current.permissions.slice().reverse(),permission_matrix:2})).status,403);
  await ok('owner','role/profile',{...current,permissions:current.permissions.slice().reverse(),permission_matrix:2});
  current=(await ok('owner','state')).role_catalog[role];
  await ok('owner','role/profile',{...current,permissions:current.permissions.filter(key=>key!=='kitchen-documents.delete'),permission_matrix:2});
  const draft=make();await ok('peer','material',draft);
  assert.equal((await request('peer','material/remove',{id:draft.id,version:1})).status,403);
  current=(await ok('owner','state')).role_catalog[role];
  await ok('owner','role/profile',{...current,permissions:[...current.permissions,'kitchen-documents.delete'],permission_matrix:2});
  const original=db.batch;let revoke=true;
  db.batch=async statements=>{if(revoke){revoke=false;await db.prepare('UPDATE role_profiles SET permissions=?,version=version+1 WHERE id=?').bind(JSON.stringify(rights),role).run();}return original(statements);};
  try{assert.equal((await request('peer','material',{...draft,edit:true,version:1,title:'Запрещено'})).status,403);}finally{db.batch=original;}
  assert.equal((await db.prepare('SELECT title FROM materials WHERE id=?').bind(draft.id).first('title')),draft.title);
  current=(await ok('owner','state')).role_catalog[role];
  await ok('owner','role/profile',{...current,permissions:[...current.permissions,'kitchen-documents.delete'],permission_matrix:2});
  assert.equal((await request('peer','material',make())).status,403);
  await ok('peer','material/remove',{id:draft.id,version:1});
});

test('bar extra-hours role stays attached to the exact daily CAS write without changing payroll or staff roles',async t=>{
  const {ok,request,db}=await fixture(t),route='schedule/extra-hours',week=route+'?area=bar&day=2026-12-04';
  const write={area:'bar',day:'2026-12-04',member_id:'other',minutes:90,version:0,write_id:id(),shift_role:'waiter'};
  const before=await db.prepare("SELECT role FROM members WHERE id='other'").first('role');
  assert.equal((await request('lead',route,{...write,shift_role:''})).status,400);
  await ok('lead',route,write);assert.deepEqual(await ok('lead',route,write),{version:1});
  const row=async()=>(await ok('lead',week)).items.find(item=>item.member_id==='other'&&item.day===write.day);
  assert.equal((await row()).shift_role,'waiter');
  assert.equal((await request('lead',route,{...write,version:1,write_id:id(),shift_role:''})).status,400);
  for(const changed of [{shift_role:'barista'},{minutes:120},{version:1,shift_role:'barista'}])assert.equal((await request('lead',route,{...write,...changed})).status,409);
  assert.equal((await row()).shift_role,'waiter');
  const batch=db.batch;
  db.batch=statements=>batch([statements[0],{execute(){throw Error('synthetic metadata failure');}},...statements.slice(2)]);
  try{await assert.rejects(scheduleExtraHours(db,{id:'lead',role:'manager',profile:defaultRoles.manager,staff_access:true,active_format:'brew',home_format:'brew'}, {...write,version:1,write_id:id(),shift_role:'barista'},true),/synthetic metadata failure/);}
  finally{db.batch=batch;}
  assert.equal((await row()).version,1);assert.equal((await row()).shift_role,'waiter');
  const legacy={...write,version:1,write_id:id(),minutes:120};delete legacy.shift_role;
  await ok('lead',route,legacy);assert.equal((await row()).shift_role,'waiter');
  const competing=await Promise.all(['waiter','barista'].map(shift_role=>request('lead',route,{...write,version:2,write_id:id(),shift_role})));
  assert.deepEqual(competing.map(r=>r.status).sort(),[200,409]);
  const current=await row();assert.equal(current.version,3);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'extra-hours-role/%'").first('n'),1);
  await ok('lead',route,{...write,version:3,write_id:id(),minutes:0,shift_role:''});
  assert.equal((await row()).shift_role,null);assert.equal(await db.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'extra-hours-role/%'").first('n'),0);
  await ok('lead',route,{...write,day:'2026-12-05',write_id:id(),shift_role:'barista'});
  await ok('lead',route,{...write,member_id:'tech',write_id:id()});
  assert.equal((await row()).shift_role,null);
  for(const rejected of [{shift_role:'manager'},{area:'kitchen'},{member_id:'fest'},{member_id:'pending'}])assert.ok([400,404].includes((await request('lead',route,{...write,...rejected,write_id:id()})).status));
  assert.equal((await request('other',route,{...write,write_id:id()})).status,403);
  const historical={...write,member_id:'lead',write_id:id()};delete historical.shift_role;
  await ok('lead',route,historical);assert.equal((await ok('lead',week)).items.find(r=>r.member_id==='lead').shift_role,null);
  await ok('lead',route,{...historical,version:1,write_id:id(),shift_role:''});
  assert.equal(await db.prepare("SELECT role FROM members WHERE id='other'").first('role'),before);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM schedule_shifts').first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM schedule_publication').first('n'),0);
});

test('specialist author replied mark persists through reads until specialist replies',async t=>{
 const {ok}=await reportFixture(t),ticket=id();await ok('other','support',form(ticket,'Синтетическое уточнение',null));
 const row=async()=>(await ok('tech','support')).items.find(item=>item.id===ticket);
 assert.equal((await row()).author_replied,0);
 await ok('other','support/messages',{id:ticket,token:id(),body:'Альбом работает, Live Photo пока нет'});
 assert.equal((await row()).author_replied,1);await ok('tech','support/messages?id='+ticket);assert.equal((await row()).author_replied,1);
 await ok('tech','support/messages',{id:ticket,token:id(),body:'Проверяем Live Photo'});assert.equal((await row()).author_replied,0);
 await ok('other','support/messages',{id:ticket,token:id(),body:'Повторное уточнение'});assert.equal((await row()).author_replied,1);
 await ok('tech','support/update',{id:ticket,version:1,response:'Ответ специалиста в карточке',status:'in_progress'});assert.equal((await row()).author_replied,0);
});

test('creation is closed to four roles in both formats, preserving prior reports and photo feedback',async t=>{
  const {db,env,request,ok}=await fixture(t);
  for(const actor of ['other','fest']){
    for(const role of ['barista','cook','courier','other']){
      await db.prepare('UPDATE members SET role=? WHERE id=?').bind(role,actor).run();
      for(const path of ['support','support?media=1'])assert.equal((await request(actor,path,form(id()))).status,403);
      assert.equal((await request(actor,'uploads/begin',{id:id(),target:'support',version:0,report:id(),file:{id:id(),name:'test.png',size:sample.length,mime:'image/png'}})).status,403);
    }
    await db.prepare("UPDATE members SET role='utility' WHERE id=?").bind(actor).run();
    const ticket=id(),operation=id(),submit=(count=10,version=0,reopen=false)=>{
      const data=new FormData();data.set('operation',operation);data.set('id',ticket);
      if(version){data.set('version',version);data.set('feedback','Нужна ещё проверка');if(reopen)data.set('reopen','1');}
      else data.set('description','Пример');
      for(let i=0;i<count;i++)data.append('attachment',new Blob([sample],{type:'image/png'}),i+'.png');
      return data;
    };
    assert.equal((await request(actor,'support?media=1',submit(11))).status,400);
    await ok(actor,'support?media=1',submit());
    const specialist=actor==='other'?'tech':'tech2',feedback='support/feedback?media=1';
    await ok(specialist,'support/update',{id:ticket,version:1,response:'Проверьте',status:'in_progress',request_confirmation:true});
    await db.prepare("UPDATE members SET role='barista' WHERE id=?").bind(actor).run();
    assert.equal((await request(specialist,feedback,submit(1,2))).status,404);
    assert.equal((await request(actor,feedback,submit(11,2))).status,400);
    const result=await ok(actor,feedback,submit(10,2));
    assert.deepEqual(result,await ok(actor,feedback,submit(10,2)));
    assert.equal((await request(actor,feedback,submit(1,2))).status,409);
    const item=(await ok(actor,'support')).items[0];assert.equal(item.version,3);
    assert.equal(item.attachments.length,10);assert.equal(item.feedback_files[0].files.length,10);
    const path='support/attachment?id='+ticket+'&file='+item.feedback_files[0].files[4].id;
    assert.equal((await request('peer',path)).status,404);
    assert.deepEqual(Buffer.from(await (await request(specialist,path)).arrayBuffer()),sample);
    await ok('owner','support/update',{id:ticket,version:3,response:'Повторно проверено',status:'resolved',owner_override:true});
    await ok(actor,feedback,submit(10,4,true));
    const updated=(await ok(actor,'support')).items[0];
    assert.equal(updated.feedback_files.length,2);assert.equal(updated.attachments.length,10);
    await ok('owner','support/update',{id:ticket,version:5,response:'Проверено',status:'resolved',owner_override:true});
    const {purgeResolvedReports}=await import('../src/server/support-retention.js');
    await purgeResolvedReports(env,ticket);
    assert.equal((await request(actor,path)).status,actor==='other'?404:200);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM board_entries WHERE kind='support-attachments' AND branch=?").bind(ticket).first('n'),actor==='other'?0:2);
  }
});

test('support reply order follows successful writes per report with a fixed or late clock',async t=>{
  const {ok,request}=await reportFixture(t),ticket=id(),other=id(),start=Date.now();
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const card=async(report=ticket)=>(await ok('tech','support')).items.find(item=>item.id===report);
  const history=async()=>(await ok('tech','support/messages?id='+ticket)).items;
  const checkCard=async(version,updatedAt,replied)=>{
    const row=await card();
    assert.deepEqual([row.version,row.updated_at,row.author_replied],[version,updatedAt,replied]);
  };
  await ok('other','support',form(ticket,'Сроки',null));
  await checkCard(1,start,0);
  const first={id:ticket,token:id(),body:'Первый вопрос'};
  const receipt=await ok('other','support/messages',first);
  assert.equal((await history())[0].created_at,start);
  await checkCard(1,start,1); // Equal timestamps, including existing history, still count.
  now=start+1000;
  await ok('other','support',form(other,'Другая карточка',null));
  await ok('other','support/messages',{id:other,token:id(),body:'Другой вопрос'});
  const separate=await card(other);
  now=start;
  const update={id:ticket,version:1,response:'Ответ',status:'in_progress'};
  await ok('tech','support/update',update);
  await checkCard(2,start+1,0);
  assert.deepEqual(await ok('other','support/messages',first),receipt);
  await checkCard(2,start+1,0);
  now=start-100;
  const message=(actor,body)=>ok(actor,'support/messages',{id:ticket,token:id(),body});
  await message('other','Уточнение');
  await checkCard(2,start+1,1);
  await ok('tech','support/update',update);
  assert.equal((await request('tech','support/update',{...update,response:'Другая версия'})).status,409);
  assert.equal((await request('other','support/messages',{...first,body:'Повтор с изменением'})).status,409);
  await checkCard(2,start+1,1);
  await message('tech','Ответ в переписке');
  await checkCard(2,start+1,0);
  await message('other','Ещё вопрос');
  const messages=await history();
  assert.deepEqual(messages.map(m=>m.created_at),[start,start+1,start+1,start+1]);
  assert.deepEqual(messages.map(m=>m.side),['author','author','specialist','author']);
  await checkCard(2,start+1,1);
  await ok('other','support/edit',editForm(ticket,2,'Новые сроки'));
  await checkCard(3,start+2,0);
  await ok('tech','support/update',{...update,version:3,request_confirmation:true});
  await checkCard(4,start+2,0); // No further clock shift without a new message.
  await message('other','Проверка');
  await ok('other','support/feedback',{id:ticket,version:4,accepted:true});
  await checkCard(5,start+3,0);
  await message('other','Дополнение');
  await checkCard(5,start+3,1);
  await ok('other','support/feedback',{id:ticket,version:5,accepted:false,reopen:true,feedback:'Остался вопрос'});
  await checkCard(6,start+4,0);
  now=start+100;
  await message('other','Новый вопрос');
  await checkCard(6,start+4,1);
  now+=10;
  await ok('tech','support/update',{...update,version:6});
  await checkCard(7,now,0);
  assert.deepEqual(await card(other),separate);
});

test('support media edits order against messages committed during upload, including feedback and purge retries',async t=>{
  const {ok,request,env}=await reportFixture(t),ticket=id(),start=Date.now();
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const card=async()=>(await ok('tech','support')).items.find(item=>item.id===ticket);
  const message=()=>ok('other','support/messages',{id:ticket,token:id(),body:'Проверка'});
  const media=(data,operation=id())=>{
    data.set('operation',operation);
    data.append('attachment',new Blob([sample],{type:'image/png'}),'photo.png');
    return data;
  };
  await ok('other','support?media=1',media(form(ticket,'Проверка',null)));
  assert.equal((await card()).author_replied,0);
  const put=env.BUCKET.put;
  env.BUCKET.put=async(...args)=>{
    const stored=await put(...args);
    now=start+200;
    await message();
    assert.equal((await card()).author_replied,1);
    return stored;
  };
  await ok('other','support/edit?media=1',media(editForm(ticket,1,'Правка')));
  env.BUCKET.put=put;
  let row=await card();
  assert.deepEqual([row.updated_at,row.author_replied,row.attachments.length],[start+201,0,2]);
  const review=version=>ok('tech','support/update',{id:ticket,version,status:'in_progress',response:'Проверьте',request_confirmation:true});
  await review(2);
  await message();
  const operation=id(),feedback=()=>{
    const data=new FormData();
    data.set('id',ticket);data.set('version','3');data.set('feedback','Замечание');
    return ok('other','support/feedback?media=1',media(data,operation));
  };
  await feedback();
  row=await card();
  assert.deepEqual([row.updated_at,row.author_replied,row.feedback_files.length],[start+202,0,1]);
  await message();
  await feedback();
  assert.equal((await card()).author_replied,1);
  await review(4);
  await message();
  const accepted={id:ticket,version:5,accepted:true};
  await ok('other','support/feedback',accepted);
  const confirmed=await card();
  assert.deepEqual([confirmed.updated_at,confirmed.author_replied],[start+204,0]);
  const {purgeResolvedReports}=await import('../src/server/support-retention.js');
  assert.equal(await purgeResolvedReports(env,ticket),1);
  now=confirmed.updated_at+3600000-1;
  assert.equal((await ok('other','support/feedback',accepted)).status,'resolved');
  now++;
  assert.equal((await request('other','support/feedback',accepted)).status,404);
});

test('section evidence is scoped, closed, idempotent and expires without another submission',async t=>{
  const {request,db,ok}=await reportFixture(t);
  const {purgeSections,sectionSummary,collectSections}=await import('../src/server/section-diagnostics.js');
  const path='support/diagnostics',build='c'.repeat(64),nonce='1'.repeat(32);
  const headers={'X-Okta-Account':'other','X-Okta-Format':'brew',Origin:'https://desk.test'};
  const row=['history','stream','deadline',200,7,'cellular','android',1,-1];
  const body={age:1,build,nonce,events:[row]};
  for(const actor of ['other','tech','fest','pending','lead'])assert.equal((await request(actor,path)).status,403);
  const post=(payload,extra={})=>request('other',path,payload,{...headers,...extra});
  assert.equal((await post(body,{Origin:'https://foreign.test'})).status,403);
  for(const field of ['X-Okta-Account','X-Okta-Format'])assert.equal((await post(body,{[field]:'wrong'})).status,409);
  assert.equal((await request('fest',path,body,{...headers,'X-Okta-Format':'fest','X-Okta-Account':'fest'})).status,403);
  for(const patch of [{age:24},{events:[['thread?secret',...row.slice(1)]]},{nonce:'name'},{events:[[...row,'secret']]},
    {events:Array(9).fill(row)},{path:'secret'},{build:'secret'},{events:[row.slice(0,8).concat('secret')]}]){
    const response=await post({...body,...patch});
    assert.equal(response.status,400);assert.doesNotMatch(await response.text(),/secret/);
  }
  assert.equal((await post({...body,path:'x'.repeat(2000)})).status,413);
  assert.deepEqual(await ok('owner',path),{items:[],truncated:false,enabled:false,canIdentify:false});
  assert.equal((await post(body)).status,200);
  assert.equal((await post(body)).status,200);
  const {items}=await ok('owner',path);
  assert.equal(items.length,1);
  assert.match(items[0].incident,/^[0-9a-f]{16}$/);
  assert.deepEqual(items[0],{at:(Math.floor(Date.now()/300000)-1)*300000,incident:items[0].incident,linked:false,area:'history',stage:'stream',cause:'deadline',
    status:200,seconds:7,link:'cellular',surface:'android',attempt:1,file:-1,build:'other',hits:1});
  const assets={'/desk-version.json':{text:JSON.stringify({build})}};
  await collectSections(db,{...body,nonce:'2'.repeat(32)},'other',assets);
  const summary=await sectionSummary(db);
  assert.equal(summary.items.length,2);
  assert(summary.items.some(item=>item.build===build));
  const stored=await db.prepare("SELECT * FROM local_auth_rates WHERE bucket LIKE 'section/%'").all();
  assert.doesNotMatch(JSON.stringify(stored),/secret|other@|desk.test|11111111111111111111111111111111/);
  const later=Date.now()+7*86400000;
  assert.equal((await sectionSummary(db,later)).items.length,0);
  await db.prepare("INSERT INTO local_auth_rates VALUES('auth/test',1,1,'')").run();
  await purgeSections(db,later);
  assert.equal(await db.prepare("SELECT count(*) AS n FROM local_auth_rates WHERE bucket LIKE 'section/%'").first('n'),0);
  assert.equal(await db.prepare("SELECT hits FROM local_auth_rates WHERE bucket='auth/test'").first('hits'),1);
});

test('only the personal local owner can enable short-lived incident links and resolve an active profile',async t=>{
  const {request,ok,db}=await reportFixture(t);
  const {createSession}=await import('../src/server/local-auth.js');
  const {sectionSummary,ownerSummary,diagnosticProfiles,serverFailure}=await import('../src/server/section-diagnostics.js');
  const path='support/diagnostics',profile=path+'/profile',origin='https://desk.test';
  const headers={'X-Okta-Account':'owner','X-Okta-Format':'brew',Origin:origin};
  const enable={mode:'enable-after-notice'};
  assert.equal((await request('owner',profile,enable,headers)).status,403);
  for(const actor of ['other','tech','lead','fest'])assert.equal((await request(actor,profile,enable,{...headers,'X-Okta-Account':actor,'X-Okta-Format':actor==='fest'?'fest':'brew'})).status,403);
  await db.prepare("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('owner','owner@desk.test','fixture')").run();
  const local={...headers,Cookie:(await createSession(db,'owner',1)).split(';')[0]};
  assert.equal((await request(null,profile,enable,{...local,Origin:'https://elsewhere.test'})).status,403);
  assert.equal((await request(null,profile,{...enable,name:'leak'},local)).status,400);
  const actor={id:'other',active_format:'brew',staff_access:true};
  const fail=()=>serverFailure(db,actor,'thread','GET',new TypeError('PRIVATE_TRACE'));
  await fail();
  assert.deepEqual(await ok(null,profile,enable,local),{enabled:true});
  assert.equal((await ok(null,path,undefined,local)).items[0].linked,false);
  await fail();
  const summary=await ok(null,path,undefined,local),linked=summary.items.filter(r=>r.linked);
  assert.equal(summary.canIdentify,true);assert.equal(linked.length,1);assert.equal(linked[0].cause,'type');assert.equal(linked[0].stage,'server');
  const match={incident:linked[0].incident};
  const person=await ok(null,profile,match,local);
  assert.equal(person.name,'other');
  const staff=await sectionSummary(db);
  assert.equal(staff.items.length,2);
  assert(staff.items.every(r=>!('name' in r)&&!('linked' in r)&&r.incident!==match.incident));
  assert.doesNotMatch(JSON.stringify(staff),/PRIVATE_TRACE|other@/);
  const stored=await db.prepare("SELECT bucket,stamp FROM local_auth_rates WHERE bucket LIKE 'section/%'").all();
  assert.doesNotMatch(JSON.stringify(stored),/PRIVATE_TRACE|other@|\|other\|thread\|other/);
  await db.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='other'").run();
  assert.equal((await request(null,profile,match,local)).status,404);
  await approveFixture(db,'other');
  assert.deepEqual(await ok(null,profile,{mode:'disable'},local),{enabled:false});
  assert.equal((await request(null,profile,match,local)).status,404);
  await ok(null,profile,enable,local);
  assert.equal((await request(null,profile,match,local)).status,404);
  await fail();
  assert((await ownerSummary(db)).items.some(row=>row.linked));
  assert(!(await ownerSummary(db,Date.now()+86400000)).items.some(row=>row.linked));
  await assert.rejects(diagnosticProfiles(db,match),{status:404});
});

test('delayed batches never link to an earlier activation, including after switching off and on',async t=>{
  const {db}=await reportFixture(t);
  const {ownerSummary,diagnosticProfiles,collectSections}=await import('../src/server/section-diagnostics.js');
  const start=1800000000010,enable={mode:'enable-after-notice'};
  await diagnosticProfiles(db,enable,start);
  const send=(n,age,at)=>collectSections(db,{age,build:'e'.repeat(64),nonce:String(n).repeat(32),
    events:[['Chats','js','network',0,1,'unknown','web',0,1]]},'other',null,at);
  const linked=async at=>(await ownerSummary(db,at)).items.filter(row=>row.linked).length;
  await send(1,0,start+1);
  await send(2,12,start+300000);
  assert.equal(await linked(start+300000),0);
  await send(3,0,start+300000);
  assert.equal(await linked(start+300001),0);
  await send(5,0,start+600000);
  assert.equal(await linked(start+600001),1);
  await collectSections(db,{age:0,build:'e'.repeat(64),nonce:'6'.repeat(32),
    events:[['Chats','js','network',0,1,'unknown','web',0,1],['runtimePromise','render','type',0,0,'wifi','web',0,3,1,7]]},
    'other',null,start+600001);
  assert.equal(await linked(start+600001),1);
  await diagnosticProfiles(db,{mode:'disable'},start+600002);
  await diagnosticProfiles(db,enable,start+600003);
  await send(4,1,start+900000);
  assert.equal(await linked(start+900000),0);
});

test('only signed-in personal owner can add and remove diagnostic summaries without rotating a live key',async t=>{
  const {createSession}=await import('../src/server/local-auth.js');
  const {db,request,ok}=await fixture(t);
  const grant={id:id(),channel:'api',name:'Рабочая интеграция',days:7,scopes:['chat.read']};
  const raw='okb_'+createHash('sha256').update(id()).digest('hex'),headers={'X-Okta-Token':raw};
  const run=tool=>request(null,'assistant/run',{tool,arguments:{}},headers);
  const edit={id:grant.id,previous:grant.scopes,enabled:true,confirm:true};
  await ok('owner','grants/request',grant);
  await ok('owner','grants/claim',{id:grant.id,digest:createHash('sha256').update(raw).digest('hex')});
  assert.equal((await run('support_diagnostics')).status,403);
  assert.equal((await request('owner','grants/diagnostics',edit)).status,403);
  assert.ok(!(await ok('owner','grants')).items[0].can_choose_diagnostics);
  await db.prepare("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('owner','owner@desk.test','test')").run();
  const session={Cookie:(await createSession(db,'owner',1)).split(';')[0],Origin:'https://desk.test'};
  const get=async()=>(await ok(null,'grants',undefined,session)).items[0];
  const before=await get();
  assert.equal(before.can_choose_diagnostics,true);
  const both=['chat.read','diagnostics.read'];
  assert.equal((await request(null,'grants/permissions',{...edit,scopes:both},session)).status,403);
  await ok(null,'grants/diagnostics',edit,session);
  const active=await get();
  assert.equal(before.expires_at,active.expires_at);
  assert.deepEqual(active.scopes,both);
  assert.deepEqual(await (await run('support_diagnostics')).json(),{items:[],truncated:false});
  for(const tool of ['support_reports','support_update','support_screenshot','support_messages'])
    assert.equal((await run(tool)).status,403);
  const work=['shift.read'];
  await ok(null,'grants/permissions',{id:grant.id,previous:both,scopes:work},session);
  assert.equal((await run('support_diagnostics')).status,200);
  assert.equal((await request(null,'grants/diagnostics',{...edit,previous:both,enabled:false},session)).status,409);
  await ok(null,'grants/diagnostics',{...edit,previous:(await get()).scopes,enabled:false},session);
  assert.deepEqual((await get()).scopes,work);
  assert.equal((await run('support_diagnostics')).status,403);
  assert.equal((await run('coffeehouses')).status,200);
  await db.prepare('UPDATE assistant_grants SET expires_at=1 WHERE id=?').bind(grant.id).run();
  assert.ok(!(await get()).can_choose_diagnostics);
  assert.ok([403,409].includes((await request(null,'grants/diagnostics',{...edit,previous:work},session)).status));
  assert.equal((await run('support_diagnostics')).status,401);
});

test('Brew API 503 is scoped to the server and never exports the response or caller',async t=>{
  const {db}=await reportFixture(t);
  const {ApiError}=await import('../src/server/common.js');
  const {sectionSummary,serverFailure}=await import('../src/server/section-diagnostics.js');
  const actor={id:'synthetic-person',active_format:'brew',staff_access:true};
  const err=new ApiError(503,'PRIVATE_RESPONSE');
  await serverFailure(db,{...actor,active_format:'fest'},'activity','GET',err);
  await serverFailure(db,actor,'support/diagnostics','POST',err);
  await serverFailure(db,actor,'activity','GET',err);
  const {items}=await sectionSummary(db);
  assert.deepEqual(items.map(i=>[i.area,i.stage,i.cause,i.status]),[['activity','server','http',503]]);
  assert.doesNotMatch(JSON.stringify(items),/PRIVATE_RESPONSE|synthetic-person/);
});

test('182: network context survives the closed event store and anonymous summary without changing owner controls',async t=>{
  const {request,ok,db}=await reportFixture(t);
  const {sectionSummary}=await import('../src/server/section-diagnostics.js');
  const {renderSummary}=await import('../scripts/section-summary.mjs');
  const path='support/diagnostics';
  const headers={'X-Okta-Account':'other','X-Okta-Format':'brew',Origin:'https://desk.test'};
  const event=['history','stream','deadline',200,7,'wifi','android',1,-1,'cellular',0,1];
  const body={age:0,build:'c'.repeat(64),nonce:'1'.repeat(32),events:[event,
    ['message','write','httpFormat',503,1,'unknown','web',0,-1],
    ['runtimeError','render','syntax',0,0,'wifi','web',0,4,36,7]]};
  for(const [i,value] of [[9,'text'],[10,-1],[11,null],[8,0],[6,'server']]){
    assert.equal((await request('other',path,{...body,events:[event.with(i,value)]},headers)).status,400);
  }
  for(let n=0;n<2;n++)assert.equal((await request('other',path,body,headers)).status,200);
  assert.equal((await request('other',path)).status,403);
  const owner=await ok('owner',path),sample=await sectionSummary(db);
  assert.equal(owner.enabled,false);
  assert.equal(sample.items.length,3);
  assert.notEqual(sample.items[0].incident,owner.items[0].incident);
  assert(sample.items.every(r=>!('linked' in r)&&r.incident===sample.items[0].incident&&r.hits===1));
  const [context,plain,frame]=sample.items;
  assert.deepEqual([context.from,context.offlineDuring,context.readDuring],['cellular',0,1]);
  assert(!('line' in context)&&!('from' in plain)&&!('from' in frame));
  assert.deepEqual([frame.line,frame.column],[36,7]);
  assert.match(renderSummary(sample),/cellular → wifi \/ параллельный ответ/);
  for(const patch of [{from:'text'},{offlineDuring:'0'},{line:1,column:2},{readDuring:undefined}]){
    assert.throws(()=>renderSummary({...sample,items:[{...context,...patch}]}));
  }
});
