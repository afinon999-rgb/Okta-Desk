import {pdfFile} from './media-samples.mjs';
import test from 'node:test';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {allTopics,commonChatId,filterDirectChats,filterTopics,validTopicEmoji} from '../src/topics.js';
import {database} from '../scripts/local-db.mjs';
import {draftKey,editDraft,readDraft,prepareSend,finishSend} from '../src/client/drafts.js';
import {handleApi} from '../src/server/api.js';
import {mutate} from '../src/server/team-data.js';
import {cafeDay,dayDelta,onDay} from '../src/shared.js';
const day=cafeDay(),origin='https://smena.test',email='owner@coffee.test';
function fixture(t){
 const DB=database();t.after(()=>DB.close());
 const ready=new Set();
 const call=async(auth,path,payload)=>{
   const headers={};
   if(auth){headers['oai-authenticated-user-id']=auth;headers['oai-authenticated-user-email']=auth==='owner'?email:auth+'@coffee.test';}
   if(auth&&!ready.has(auth)){
     const r=await handleApi(new Request(origin+'/api/format/choose',{method:'POST',headers:{...headers,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({...registrationDetails(headers['oai-authenticated-user-email']),format:'brew',role:'barista'})}),{DB,TEAM_OWNER_EMAIL:email});
     assert.equal(r.status,200);await approveFixture(DB,auth);ready.add(auth);
   }
   if(payload){headers.Origin=origin;headers['Content-Type']='application/json';}
   const request=new Request(origin+'/api/'+path,{headers,method:payload?'POST':'GET',...(payload?{body:JSON.stringify(payload)}:{})});
   return handleApi(request,{DB,TEAM_OWNER_EMAIL:email});
 };
 const ok=async(...args)=>{const r=await call(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
 return {DB,call,ok};
}
test('workspace requires identity, stock examples initialize once, and the owner role cannot be claimed by another viewer',async t=>{
 const {call,ok}=fixture(t);assert.equal((await call(null,'state')).status,401);
 const member=await ok('first','state');assert.equal(member.viewer.role,'barista');
 const s=await ok('owner','state');assert.equal(s.viewer.role,'manager');assert.equal(s.topics.length,9);assert.equal(s.materials.length,1);assert.equal(s.materials[0].kind,'checklist');
 assert.equal(s.topics.find(topic=>topic.id===commonChatId).workspace,'fest');
 assert.equal((await ok('owner','state')).tasks.length,3);
 assert.equal((await call('first','role',{id:'first',role:'manager'})).status,403);
});
test('staff chat is shared across accounts, links to current materials, deduplicates retries and updates unread state',async t=>{
 const {call,ok}=fixture(t);await ok('owner','state');
 const room={id:crypto.randomUUID(),title:'Тема проверки',area:'bar'};
 await ok('owner','topic',room);const msg={topic_id:room.id,token:crypto.randomUUID(),body:'Первая партия готова',material_id:'open-bar'};
 await ok('staff','message',msg);await ok('staff','message',msg);
 assert.equal((await ok('owner','state')).topics.find(x=>x.id===room.id).unread,1);
 const {messages}=await ok('owner','thread?id='+room.id);assert.equal(messages.length,1);assert.equal(messages[0].material_id,'open-bar');
 await ok('owner','read',{topic_id:room.id,seq:messages[0].seq});assert.equal((await ok('owner','state')).topics.find(x=>x.id===room.id).unread,0);
 assert.equal((await call('staff','message',{...msg,token:crypto.randomUUID(),topic_id:'announcements'})).status,403);
});
test('only a current leader with the creation right can add topics, while staff can still start direct chats',async t=>{
 const {DB,ok,call}=fixture(t);
 const topic={id:crypto.randomUUID(),title:'Новая поставка',region:'domodedovo',area:'bar'};
 await ok('owner','state');await ok('staff','state');
 const roles=(await ok('owner','state')).role_catalog;
 assert.equal(roles.courier.permissions.includes('topics.create'),false);
 assert.equal((await call('owner','role/profile',{...roles.courier,permissions:['topics.create']})).status,400);
 // A profile saved before topic creation was restricted still runs on existing deployments.
 await DB.prepare("INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES('courier','Доставщик','доставщик','all',0,?,1)").bind('["topics.create","invoices.upload"]').run();
 const legacy=(await ok('staff','state')).viewer;
 assert.equal(legacy.profile.permissions.includes('topics.create'),false);
 assert.equal((await call('staff','topic',topic)).status,403);
 assert((await ok('staff','direct',{person_id:'owner'})).id.startsWith('dm:'));
 await ok('owner','role',{id:'staff',role:'barChef'});
 const chef=(await ok('staff','state')).viewer;
 await Promise.all([ok('staff','topic',topic),ok('staff','topic',topic)]);
 assert.equal((await call('staff','topic',{...topic,title:'Другая тема'})).status,409);
 assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM topics WHERE id=?').bind(topic.id).first('n'),1);
 await ok('owner','role/profile',{...roles.barChef,permissions:[]});
 const next={...topic,id:crypto.randomUUID()};
 await assert.rejects(mutate('topic',next,DB,chef),{status:403});
 const leadership={...next,kind:'lead',region:'global'};
 await assert.rejects(mutate('topic',leadership,DB,chef),{status:403});
 assert.equal((await call('staff','topic',leadership)).status,403);
 assert.equal((await call('staff','topic',next)).status,403);
 await ok('owner','role',{id:'staff',role:'courier'});
 await assert.rejects(mutate('topic',topic,DB,chef),{status:403});
 assert.equal(await DB.prepare('SELECT id FROM topics WHERE id=?').bind(next.id).first(),null);
 await ok('owner','topic',next);
});
test('chef access, attachment round trip, current versions and conflicting edits',async t=>{
 const {call,ok}=fixture(t);await ok('bar-chief','state');await ok('owner','role',{id:'bar-chief',role:'barChef'});
 const card={id:crypto.randomUUID(),kind:'guide',title:'Образец карты',area:'bar',steps:'Смешать',file:{name:'карта.pdf',type:'application/pdf',data:pdfFile().toString('base64')}};
 await ok('bar-chief','material',card);assert.equal((await call('new','file?id='+card.id)).status,403);assert.equal((await call('bar-chief','file?id='+card.id)).headers.get('Content-Type'),'application/pdf');assert.equal(await (await call('bar-chief','file?id='+card.id)).text(),pdfFile().toString());
 assert.equal((await call('bar-chief','material',{...card,id:crypto.randomUUID(),area:'kitchen'})).status,403);
 const patch={...card,edit:true,version:1,steps:'Новый шаг',file:null};await ok('bar-chief','material',patch);
 assert.equal((await call('bar-chief','material',patch)).status,409);
 assert.equal((await ok('new','state')).materials.find(x=>x.id===card.id).steps,'Новый шаг');
});
test('one person can complete a shared task for the team and retries produce one completion per workday',async t=>{
 const {ok,call}=fixture(t);await ok('barista','state');await ok('cook','state');await ok('owner','role',{id:'barista',role:'barista'});await ok('owner','role',{id:'cook',role:'cook'});
 const task={id:crypto.randomUUID(),title:'Взвесить кофе',branch:'essentuki',area:'bar',audience:'barista',material_id:'open-bar',start_date:day,time:'09:10',repeat_mode:'daily'};
 await ok('owner','task',task);assert(!(await ok('cook','state')).tasks.some(t=>t.id===task.id));assert.equal((await call('cook','done',{id:task.id,day,done:true})).status,403);
 await Promise.all([ok('barista','done',{id:task.id,day,done:true}),ok('owner','done',{id:task.id,day,done:true})]);
 const s=await ok('owner','state');assert.equal(s.completions.filter(c=>c.task_id===task.id).length,1);
 assert.equal((await ok('owner','state?day='+dayDelta(day,1))).completions.length,0);
 await ok('owner','done',{id:task.id,day,done:false});assert.equal((await ok('owner','state')).completions.length,0);
 assert.equal((await call('barista','done',{id:task.id,day:dayDelta(day,1),done:true})).status,400);
});
test('calendar contains Moscow time converted to UTC, recurrence and an alert, and is scoped to the assignee',async t=>{
 const {ok,call}=fixture(t);await ok('staff','state');
 const x={id:crypto.randomUUID(),title:'Проверить смену, вернуть ключи',person_id:'staff',branch:'kirova',area:'all',start_date:'2026-11-20',time:'12:30',repeat_mode:'weekdays'};
 await ok('owner','task',x);
 assert.equal((await call('other','calendar?id='+x.id)).status,403);
 const r=await call('staff','calendar?id='+x.id+'&day=2026-11-21');assert(r.ok);
 const out=await r.text();assert.match(out,/DTSTART:20261123T093000Z/);assert.match(out,/RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR/);assert.match(out,/BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:PT0M/);
 for(const line of out.split('\r\n'))assert(Buffer.byteLength(line)<=75);
});
test('only the owner assigns employee roles while managers, owners and self-role targets stay protected',async t=>{
 const {ok,call}=fixture(t);await ok('owner','state');await ok('lead','state');await ok('other','state');
 await ok('owner','role',{id:'lead',role:'manager'});assert.equal((await ok('lead','state')).viewer.role,'manager');
 assert.equal((await call('lead','role',{id:'owner',role:'barista'})).status,403);
 assert.equal((await call('lead','role',{id:'lead',role:'barista'})).status,403);
 assert.equal((await call('lead','role',{id:'other',role:'manager'})).status,403);
 await ok('owner','role',{id:'other',role:'manager'});assert.equal((await ok('other','state')).viewer.role,'manager');
 assert.equal((await call('lead','role',{id:'other',role:'utility'})).status,403);
 await ok('owner','role',{id:'other',role:'utility'});assert.equal((await ok('other','state')).viewer.role,'utility');
});
test('production Worker serves the mobile shell, bundled scripts, images and all PWA icons',async()=>{
 const {default:worker}=await import('../dist/server/index.js');
 const get=p=>worker.fetch(new Request(origin+p),{});
 const html=await (await get('/')).text();assert.match(html,/viewport-fit=cover/);
 for(const url of [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(m=>m[1]))assert.equal((await get(url)).status,200,url);
 const initialManifest=await get('/manifest.webmanifest');
 assert.equal(initialManifest.headers.get('Cache-Control'),'private, no-cache');
 assert.equal((await get('/sw.js')).headers.get('Cache-Control'),'private, no-cache');
 assert.equal((await get('/')).headers.get('Cache-Control'),'private, no-cache');
 assert.equal((await get('/api/state')).headers.get('Cache-Control'),'no-store');
 const manifest=await initialManifest.json();
 const unchanged=await worker.fetch(new Request(origin+'/manifest.webmanifest',{headers:{'If-None-Match':initialManifest.headers.get('ETag')}}),{});
 assert.equal(unchanged.status,304);assert.equal(await unchanged.text(),'');
 const others=await worker.fetch(new Request(origin+'/manifest.webmanifest',{headers:{'If-None-Match':'"obsolete"'}}),{});
 assert.equal(others.status,200);

 assert.equal(manifest.name,'Okta-Desk');assert.equal(manifest.short_name,'Okta-Desk');
 assert.match(html,/<title>Главная · Okta-Desk<\/title>/);
 for(const icon of manifest.icons)assert.equal((await get(icon.src)).status,200);
 for(const [path,type] of [['/fonts/stroke.woff','font/woff'],['/fonts/montserrat-cyr.woff2','font/woff2'],['/fonts/montserrat-lat.woff2','font/woff2'],['/photos/okta-octopus.webp','image/webp']]){
   const asset=await get(path);assert.equal(asset.status,200,path);assert.equal(asset.headers.get('Content-Type'),type,path);
   assert.equal(asset.headers.get('Cache-Control'),'private, max-age=3600');
 }
 assert.equal((await get('/photos/shift.webp')).headers.get('Content-Type'),'image/webp');assert.equal((await get('/api/state')).status,401);
});

test('the emoji migration preserves existing topics, messages and read markers', async t => {
  const old = new DatabaseSync(':memory:');
  t.after(() => old.close());
  old.exec(await readFile(new URL('../drizzle/0000_daffy_mantis.sql', import.meta.url), 'utf8'));
  old.exec(`INSERT INTO members(id,name,role,joined_at) VALUES('old-user','Бариста','barista',1);
    INSERT INTO topics(id,title,description,area,created_at) VALUES('old-topic','Старый бар','','bar',1);
    INSERT INTO messages(token,topic_id,author,body,created_at) VALUES('old-msg','old-topic','old-user','Текст до обновления',2);
    INSERT INTO reads(topic_id,member_id,through_seq) VALUES('old-topic','old-user',1);`);
  old.exec(await readFile(new URL('../drizzle/0001_topic_emoji.sql', import.meta.url), 'utf8'));
  const row = old.prepare('SELECT t.title,t.emoji,m.body,r.through_seq FROM topics t JOIN messages m ON t.id=m.topic_id JOIN reads r ON t.id=r.topic_id').get();
  assert.deepEqual({...row},{title:'Старый бар',emoji:null,body:'Текст до обновления',through_seq:1});
});

test('topic emoji survive retries and are visible to another member, including legacy and Unicode variants', async t => {
  const {ok,call} = fixture(t);
  const before = await ok('owner','state');
  assert.equal(before.topics.find(r => r.id === 'announcements').emoji, '📣');
  const legacy = {id:crypto.randomUUID(), title:'Старая форма', area:'bar'};
  await ok('owner','topic',legacy);
  const modern = {id:crypto.randomUUID(), title:'Смена кухни', area:'kitchen', emoji:'👩🏽‍🍳'};
  await ok('owner','topic',modern);
  await ok('owner','topic',modern);
  const {topics} = await ok('staff','state');
  assert.equal(topics.find(room => room.id === legacy.id).emoji,'☕');
  assert.deepEqual(topics.filter(room => room.id === modern.id).map(room => room.emoji),['👩🏽‍🍳']);
  for (const emoji of ['❤️','🍰','🇧🇷','1️⃣','🫶🏾','🙂‍↕️']) assert(validTopicEmoji(emoji),emoji);
  for (const emoji of ['кофе','☕☕','7','🇷','👉текст','',{}]) {
    assert.equal((await call('owner','topic',{...modern,id:crypto.randomUUID(),emoji})).status,400);
  }
});

test('area, unread status, emoji and Russian search terms compose without changing thread order', () => {
  const rooms = [
    {title:'Зёрна недели',description:'Обжарка',emoji:'☕️',area:'bar',unread:2},
    {title:'Настройка',description:'Зёрна месяца',emoji:'⚖️',area:'bar',unread:0},
    {title:'Зёрна граната',description:'Декор',emoji:'🍽️',area:'kitchen',unread:1}
  ];
  const select = overrides => filterTopics(rooms,{...allTopics,...overrides}).map(r => r.title);
  assert.deepEqual(select({area:'bar',query:'  ЗЕРНА  '}),['Зёрна недели','Настройка']);
  assert.deepEqual(select({area:'bar',query:'зерна',unreadOnly:true}),['Зёрна недели']);
  assert.deepEqual(select({query:'☕'}),['Зёрна недели']);
  assert.deepEqual(select({area:'kitchen',unreadOnly:true}),['Зёрна граната']);
  assert.deepEqual(select({area:'kitchen',query:'☕'}),[]);
});

test('direct chat search matches only peer names and current previews, preserves order and clears', () => {
  const rooms=[
    {id:'dm:b',kind:'direct',title:'Артём',last_body:'Согласовали зёрна'},
    {id:'lead:brew',kind:'lead',title:'Артём',last_body:'Согласовали зёрна'},
    {id:'general',kind:'topic',title:'Зёрна'},
    {id:'dm:a',kind:'direct',title:'Анна',last_body:'Зёрна привезут ☕️',description:'секретный код'},
    {id:'dm:c',kind:'direct',title:'Ольга',last_body:null}
  ];
  const find=value=>filterDirectChats(rooms,value).map(room=>room.id);
  assert.deepEqual(find(' АРТЕМ '),['dm:b']);
  assert.deepEqual(find('зерна'),['dm:b','dm:a']);
  assert.deepEqual(find('☕'),['dm:a']);
  assert.deepEqual(find('ольга'),['dm:c']);
  assert.deepEqual(find('секретный код'),[]);
  assert.deepEqual(find('  '),['dm:b','dm:a','dm:c']);
});

test('a retried chat send preserves newer edits and drafts stay scoped to each employee and topic', () => {
  const bar = draftKey('barista','bar'), kitchen = draftKey('barista','kitchen'), colleague = draftKey('cook','bar');
  editDraft(bar, {text:'Проверь помол', material:'open-bar'});
  assert.equal(readDraft(kitchen).text,'');
  assert.equal(readDraft(colleague).material,'');
  const first = prepareSend(bar);
  assert.equal(prepareSend(bar).token,first.token);
  editDraft(bar,{text:'Уточнение по помолу'});
  finishSend(bar,first.token);
  assert.equal(readDraft(bar).text,'Уточнение по помолу');
  assert.equal(readDraft(bar).material,'open-bar');
  const second = prepareSend(bar);
  assert.notEqual(second.token,first.token);
  finishSend(bar,second.token);
  assert.deepEqual(readDraft(bar),{text:'',material:'',token:'',mentions:[]});
});

test('owner can revoke and restore leadership access to download original documents without closing inline reading',async t=>{
 const {DB,call,ok}=fixture(t);
 await ok('chief','state');await ok('owner','role',{id:'chief',role:'barChef'});
 const card={id:crypto.randomUUID(),title:'Тестовая инструкция',kind:'note',area:'bar',steps:'Проверить подачу',file:{name:'тест.pdf',type:'application/pdf',data:pdfFile().toString('base64')}};
 await ok('owner','material',card);
 // Existing customized leadership records predate the explicit download switch.
 await DB.prepare("INSERT INTO role_profiles(id,title,title_key,area,lead,permissions,version) VALUES('barChef','Шеф бара','шеф бара','bar',1,'[]',1)").run();
 const catalog=async()=>(await ok('owner','state')).role_catalog;
 const role=(await catalog()).barChef;
 assert(role.permissions.includes('files.download'));
 const route='file?id='+card.id;
 assert.equal((await call('chief',route)).status,200);
 await ok('owner','role/profile',{...role,permissions:role.permissions.filter(v=>v!=='files.download')});
 assert.equal((await call('chief',route)).status,403);
 assert.equal((await call('chief','document-page?source=material&id='+card.id)).status,200);
 const restored=(await catalog()).barChef;
 await ok('owner','role/profile',{...restored,permissions:[...restored.permissions,'files.download']});
 assert.equal((await call('chief',route)).status,200);
 const line=(await catalog()).barista;
 assert.equal((await call('owner','role/profile',{...line,permissions:[...line.permissions,'files.download']})).status,400);
});
