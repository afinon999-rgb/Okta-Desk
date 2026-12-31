import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {chatRemovalKind} from '../src/client/chat-removal-policy.js';
import {defaultRoles} from '../src/roles.js';
const id=()=>crypto.randomUUID();
async function fixture(t){
 const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@rights.test'};t.after(()=>DB.close());
 const request=(user,path,body)=>handleApi(new Request('https://rights.test/api/'+path,{method:body===undefined?'GET':'POST',headers:{'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@rights.test',...(body instanceof FormData?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)})}),env);
 const ok=async(...args)=>{const r=await request(...args);assert.equal(r.status,200,await r.clone().text());return r.json();};
 const join=async(user,role='barista',format='brew')=>{await ok(user,'format/choose',{...registrationDetails(user+'@rights.test',format),format,role:'barista'});await approveFixture(DB,user);await DB.prepare('UPDATE members SET role=? WHERE id=?').bind(role,user).run();};
 await join('owner');await join('staff');await join('manager','manager');await join('kitchen','kitchenChef');await join('bar','barChef');await join('sous','sousChef');await join('fest','manager','fest');
 const custom='custom:'+id();await ok('owner','role/profile',{id:custom,title:'Синтетическое руководство',area:'all',lead:true,permissions:['topics.create','topics.delete'],version:0});await join('custom',custom);
 return {DB,env,request,ok,join};
}
const fields=p=>({id:p.id,revision:p.revision,name:p.name,full_name:p.full_name,birth_date:p.birth_date,gender:p.gender});

test('five fixed roles manage employee details and assignments in their format, protecting owner and independent grants',async t=>{
 const {DB,ok,request}=await fixture(t);
 for(const actor of ['owner','manager','kitchen','bar','sous']){
  const {person,roles}=await ok(actor,'account/staff-profile?id=staff');
  if(actor!=='owner'){assert.ok(roles.some(r=>r.id==='cook')&&!roles.some(r=>r.id==='owner'));assert.equal(person.can_assign,true);assert.equal(person.email,undefined);}
  await ok(actor,'account/staff-profile',{...fields(person),name:'Синтетика '+actor});
  if(actor!=='owner')for(const extra of [{role:'owner'},{dual_access:true},{owner_access:true},{owner_note:'x'},{salary:1},{permissions:[]}])assert.equal((await request(actor,'account/staff-profile',{...fields(person),...extra})).status,400);
 }
 for(const actor of ['staff','custom'])assert.equal((await request(actor,'account/staff-profile?id=manager')).status,403);
 for(const actor of ['manager','kitchen','bar']){
  assert.equal((await request(actor,'account/staff-profile?id=fest')).status,404);
  for(const path of ['role','role/profile','staff/application-edit','staff/decision'])assert.equal((await request(actor,path,{})).status,403);
 }
 const original=(await ok('bar','account/staff-profile?id=staff')).person;
 await ok('manager','account/staff-profile',{...fields(original),name:'Параллельная правка'});
 assert.equal((await request('bar','account/staff-profile',{...fields(original),name:'Устаревшая правка'})).status,409);
 assert.equal((await DB.prepare("SELECT role FROM members WHERE id='staff'").first('role')),'barista');
 const contact=(await ok('bar','account/contact?id=staff')).person;assert.equal(contact.can_edit_profile,true);
 assert.equal((await request('bar','account/contact?id=fest')).status,404);
});

test('writeoff 206 keeps quantity and unit independently optional through edits, retries and withdrawal',async t=>{
 const {DB,ok,request}=await fixture(t),branch='kirova',item='Учебный продукт';
 const list=async()=>(await ok('staff','writeoffs?branch='+branch)).entries;
 const count=async()=>(await ok('staff','writeoffs?view=folders')).folders.find(f=>f.branch===branch).count;
 const rows=[{},{unit:'kg'},{quantity:'2'},{quantity:'0,125',unit:'kg'}].map(fields=>({id:id(),branch,item,...fields}));
 for(const row of rows)await ok('staff','writeoffs',row);
 await ok('staff','writeoffs',{...rows[0],quantity:' ',unit:null});
 assert.equal((await request('staff','writeoffs',{...rows[0],quantity:'1'})).status,409);
 const entries=await list();
 assert.equal(await count(),4);
 assert.deepEqual(rows.map(({id})=>{const row=entries.find(r=>r.id===id);return [row.quantity,row.unit];}),
   [['',''],['','kg'],['2',''],['0.125','kg']]);
 for(const invalid of [{unit:'unknown'},{unit:false},{quantity:0},{quantity:'0'},{quantity:'-1'},{quantity:'1e2'},{quantity:'0,0001'},{item:' '},{branch:''}]){
  assert.equal((await request('staff','writeoffs',{...rows[0],id:id(),...invalid})).status,400);
  assert.equal((await request('staff','writeoffs/edit',{...rows[0],revision:'',...invalid})).status,400);
 }
 const change={...rows[2],unit:'kg',revision:''};
 const saved=await ok('staff','writeoffs/edit',change);
 assert.deepEqual(await ok('staff','writeoffs/edit',change),saved);
 const kilos=async()=>(await list()).filter(e=>e.unit==='kg'&&e.quantity).reduce((sum,e)=>sum+Number(e.quantity),0);
 assert.equal(await kilos(),2.125);
 const cleared=await ok('manager','writeoffs/edit',{...change,revision:saved.revision,quantity:'',unit:''});
 assert.equal(await kilos(),0.125);
 assert.equal((await request('staff','writeoffs/edit',change)).status,409);
 const history=(await DB.prepare("SELECT body FROM board_entries WHERE kind='writeoff-history' AND branch=?").bind(change.id).all()).results;
 assert.equal(history.length,2);
 const last=history.map(r=>JSON.parse(r.body)).find(h=>h.after.revision===cleared.revision);
 assert.deepEqual(last.before.data,{quantity:'2',unit:'kg'});
 assert.deepEqual(last.after.data,{quantity:'',unit:''});
 await ok('staff','writeoffs/remove',cleared);
 assert.equal(await count(),3);
 assert.equal(await kilos(),0.125);
});

test('writeoff edit is versioned, idempotent and keeps author, business date, timestamp and photo',async t=>{
 const {DB,ok,request}=await fixture(t),entry={id:id(),branch:'kirova',item:'Синтетический продукт',quantity:'1',unit:'kg',reason:'До'};
 await ok('staff','writeoffs',entry);
 const photo=id();await DB.prepare("INSERT INTO board_uploads(id,entry_id,name,mime,size,object_key,position) VALUES(?,?,'synthetic.png','image/png',4,'synthetic-photo',0)").bind(photo,entry.id).run();
 const before=await DB.prepare('SELECT * FROM board_entries WHERE id=?').bind(entry.id).first();
 let row=(await ok('manager','writeoffs?branch=kirova')).entries[0];
 for(const actor of ['owner','manager','staff']){
  const change={id:entry.id,revision:row.revision,branch:entry.branch,item:'Правка '+actor,quantity:'0,125',unit:'kg',reason:'После'};
  const [a,b]=await Promise.all([ok(actor,'writeoffs/edit',change),ok(actor,'writeoffs/edit',change)]);assert.deepEqual(a,b);
  assert.equal((await request(actor,'writeoffs/edit',{...change,item:'Конкурент'})).status,409);
  row=(await ok(actor,'writeoffs?branch=kirova')).entries[0];assert.equal(row.revision,a.revision);assert.equal(row.files[0].id,photo);
 }
 for(const actor of ['kitchen','bar','sous','custom','fest'])assert.equal((await request(actor,'writeoffs/edit',{...entry,revision:row.revision})).status,403);
 for(const actor of ['kitchen','bar'])assert.equal((await request(actor,'writeoffs/remove',{id:entry.id,revision:row.revision})).status,403);
 for(const extra of [{photo:{}},{author:'manager'},{day:'2020-01-01'},{quantity:'0'},{branch:'unknown'},{unit:'unknown'}])assert.equal((await request('manager','writeoffs/edit',{...entry,revision:row.revision,...extra})).status,400);
 const after=await DB.prepare('SELECT * FROM board_entries WHERE id=?').bind(entry.id).first();
 for(const key of ['author','day','created_at'])assert.equal(after[key],before[key]);
 assert.equal((await DB.prepare('SELECT COUNT(*) n FROM board_entries WHERE id=?').bind(entry.id).first('n')),1);
});

test('ordinary topic removal is restricted to fixed format managers and protects system rooms',async t=>{
 const {ok,request}=await fixture(t);
 for(const actor of ['owner','manager','kitchen','bar']){
  const topic=await ok('manager','topic',{id:id(),title:'Обычная синтетическая тема',area:'all',region:'kmv'});
  for(const denied of ['staff','sous','custom'])assert.notEqual((await request(denied,'topic/removal?id='+topic.id)).status,200);
  const info=await ok(actor,'topic/removal?id='+topic.id),remove={id:topic.id,confirm:topic.id,through_seq:info.through_seq};
  await ok(actor,'topic/remove',remove);await ok(actor,'topic/remove',remove);
  assert.equal((await request('staff','thread?id='+topic.id)).status,404);
  for(const protectedId of ['bar','announcements','okta-cooks'])assert.notEqual((await request(actor,'topic/removal?id='+protectedId)).status,200);
 }
 const viewer={id:'manager',staff_access:true,role:'manager',profile:defaultRoles.manager,active_format:'brew'};
 for(const topic of [{id:'bar',kind:'topic',author:null},{id:'protected',kind:'topic',author:'x',department_access:'bar'}])assert.equal(chatRemovalKind(topic,viewer),null);
});

test('Fest ordinary topics create, appear, open, receive messages and retry only within the concrete room access',async t=>{
 const {DB,ok,request}=await fixture(t);
 const payload={id:id(),title:'Синтетическая тема Фест',area:'all',region:'kmv'};
 const topic=await ok('fest','topic',payload);assert.deepEqual(await ok('fest','topic',payload),topic);
 assert((await ok('fest','state?chat=1')).topics.some(r=>r.id===topic.id));
 await ok('fest','thread?id='+topic.id);
 const message={token:id(),topic_id:topic.id,body:'Синтетический текст'};
 assert.deepEqual(await ok('fest','message',message),await ok('fest','message',message));
 assert.equal((await ok('manager','thread?id='+topic.id)).messages[0].body,message.body);
 await ok('fest','thread?id=bar');
 const lead=await ok('fest','topic',{...payload,id:id(),kind:'lead',region:'global'});
 await ok('manager','thread?id='+lead.id);
 assert.equal((await request('staff','thread?id='+lead.id)).status,404);
 await ok('manager','topic/removal?id='+topic.id);
 await DB.prepare("INSERT INTO settings(id) VALUES('room-excluded/'||hex('fest')||'/'||?)").bind(topic.id).run();
 assert.equal((await request('fest','thread?id='+topic.id)).status,404);
 assert.notEqual((await request('fest','message',{...message,token:id()})).status,200);
 assert.equal((await DB.prepare('SELECT COUNT(*) n FROM messages WHERE topic_id=?').bind(topic.id).first('n')),1);
});

test('invoice withdrawal is limited to author, manager and owner and limited to the active format',async t=>{
 const {DB,ok,request}=await fixture(t);
 const invoice=async(workspace='brew',author='staff')=>{const key=id();await DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES(?,'invoices','paid','kirova','2026-01-01','Синтетическая накладная','',?,1,'ready','',?)").bind(key,author,workspace).run();return key;};
 for(const actor of ['kitchen','bar','sous','custom'])assert.equal((await request(actor,'entry/remove',{id:await invoice(),revision:''})).status,403);
 for(const actor of ['owner','manager','staff']){const key=await invoice();await ok(actor,'entry/remove',{id:key,revision:''});await ok(actor,'entry/remove',{id:key,revision:''});assert.equal(await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(key).first('status'),'invoice-archive');}
 const hidden=await invoice();await DB.prepare("UPDATE board_entries SET branch='hidden' WHERE id=?").bind(hidden).run();
 assert.equal((await request('staff','entry/remove',{id:hidden})).status,404);
 const draft=await invoice();await DB.prepare("UPDATE board_entries SET status='draft' WHERE id=?").bind(draft).run();
 assert.equal((await request('manager','entry/remove',{id:draft})).status,403);
 assert.equal((await request('staff','entry/remove',{id:await invoice()})).status,409);
 const foreign=await invoice('fest');for(const actor of ['owner','manager','kitchen','bar'])assert.equal((await request(actor,'entry/remove',{id:foreign})).status,404);
 const oldRole=(await ok('owner','state')).role_catalog.barista;
 await ok('owner','role/profile',{...oldRole,permissions:[...oldRole.permissions,'entries.moderate'],permission_matrix:2});
 assert.equal((await request('staff','entry/remove',{id:await invoice('brew','owner'),revision:''})).status,403);
});

test('creator appoints admins, admins remove ordinary members and inherited topics revoke immediately',async t=>{
 const {DB,ok,request,join}=await fixture(t);await join('peer');await join('other');
 const group=await ok('staff','direct/group',{id:id(),title:'Синтетическая личная группа',members:['peer','other']});
 const current=async()=>(await ok('staff','state?chat=1')).rooms.find(r=>r.id===group.id).group_version||'';
 const change=(actor,target,operation,version)=>request(actor,'direct/group-member',{id:group.id,target,operation,version});
 const child=await ok('peer','group-topic',{id:id(),parent_id:group.id,title:'Наследуемый состав',emoji:'📋'});
 assert.equal((await change('staff','peer','admin',await current())).status,200);
 const stale=await current();assert.equal((await change('peer','other','admin',stale)).status,409);
 assert.equal((await change('peer','staff','remove',stale)).status,409);
 assert.equal((await change('peer','other','remove',stale)).status,200);
 assert.equal((await request('other','thread?id='+child.id)).status,404);
 assert.equal((await change('staff','peer','member',stale)).status,409);
 assert.equal((await change('staff','peer','member',await current())).status,200);
 assert.equal((await change('peer','staff','remove',await current())).status,409);
 assert.equal((await DB.prepare('SELECT COUNT(*) n FROM topics WHERE id=?').bind(child.id).first('n')),1);
});

test('in-flight actor revocations block writeoff, profile, invoice and topic mutations atomically',async t=>{
 const {DB,env,ok,request}=await fixture(t);
 const row={id:id(),item:'До гонки',quantity:'1',unit:'kg',branch:'kirova'};await ok('staff','writeoffs',row);
 const person=(await ok('manager','account/staff-profile?id=staff')).person;
 const inv=id();await DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES(?,'invoices','paid','kirova','2026-01-01','Синтетика','','staff',1,'ready','','brew')").bind(inv).run();
 const nativePrepare=DB.prepare;
 async function revokeAt(pattern,action,body){
  let injected=false;
  const revoke=async()=>{if(!injected){injected=true;await nativePrepare("UPDATE members SET role='barista' WHERE id='manager'").run();}};
  env.DB={...DB,batch:async stmts=>{if(stmts.some(s=>s.target))await revoke();return DB.batch(stmts);},
    prepare:sql=>{const prepared=nativePrepare(sql);if(!pattern.test(sql))return prepared;return {bind:(...args)=>{const bound=prepared.bind(...args);return {...bound,target:true,run:async()=>{await revoke();return bound.run();}};}};}};
  const response=await request('manager',action,body);env.DB=DB;assert(injected);assert.notEqual(response.status,200,await response.text());
  await DB.prepare("UPDATE members SET role='manager' WHERE id='manager'").run();
 }
 await revokeAt(/^UPDATE board_entries SET branch=/,'writeoffs/edit',{...row,revision:'',item:'Не должно сохраниться'});
 assert.equal(await DB.prepare('SELECT title FROM board_entries WHERE id=?').bind(row.id).first('title'),row.item);
 // Profile changes use batch, so inject at that atomic boundary.
 env.DB={...DB,batch:async stmts=>{await DB.prepare("UPDATE members SET role='barista' WHERE id='manager'").run();return DB.batch(stmts);}};
 assert.equal((await request('manager','account/staff-profile',{...fields(person),name:'Не должно сохраниться'})).status,409);env.DB=DB;
 await DB.prepare("UPDATE members SET role='manager' WHERE id='manager'").run();
 await revokeAt(/^UPDATE board_entries SET status=/,'entry/remove',{id:inv,revision:''});
 assert.equal(await DB.prepare('SELECT status FROM board_entries WHERE id=?').bind(inv).first('status'),'ready');
 await revokeAt(/^INSERT INTO topics\(id,title/,'topic',{id:id(),title:'Не должно сохраниться',area:'all',region:'kmv'});
});

test('a room exclusion before topic INSERT denies the first write and every same-id retry in both formats',async t=>{
 const {DB,env,ok,request}=await fixture(t);
 for(const actor of ['manager','fest']){
  const body={id:id(),title:'Отозванная тема',area:'all',region:'kmv'},native=DB.prepare;let injected=false;
  env.DB={...DB,prepare:sql=>{const prepared=native(sql);if(!sql.startsWith('INSERT INTO topics(id,title'))return prepared;return {bind:(...args)=>{const bound=prepared.bind(...args);return {...bound,run:async()=>{if(!injected){injected=true;await native("INSERT INTO settings(id) VALUES('room-excluded/'||hex(?)||'/'||?)").bind(actor,body.id).run();}return bound.run();}};}};}};
  assert.equal((await request(actor,'topic',body)).status,403);env.DB=DB;assert(injected);
  assert.equal((await request(actor,'topic',body)).status,403);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM topics WHERE id=?').bind(body.id).first('n'),0);
 }
});


test('internal prep writeoffs are editable and a removed destination cannot win an in-flight edit',async t=>{
 const {DB,env,ok,request}=await fixture(t),entry={id:id(),branch:'internal:prep-kitchen',item:'Синтетическая заготовка',quantity:'1',unit:'kg'};
 await ok('staff','writeoffs',entry);const row=(await ok('kitchen','writeoffs?branch='+entry.branch)).entries[0];
 const update={...entry,revision:row.revision,quantity:'2'};const saved=await ok('manager','writeoffs/edit',update);
 const native=DB.prepare;let injected=false;
 env.DB={...DB,batch:async stmts=>{if(stmts.some(s=>s.target)){injected=true;await native('DELETE FROM venues WHERE workspace=? AND id=?').bind('brew',entry.branch).run();}return DB.batch(stmts);},
  prepare:sql=>{const prepared=native(sql);if(!sql.startsWith('UPDATE board_entries SET branch='))return prepared;return {bind:(...args)=>({...prepared.bind(...args),target:true})};}};
 assert.equal((await request('manager','writeoffs/edit',{...update,revision:saved.revision,quantity:'3'})).status,409);assert(injected);env.DB=DB;
 assert.equal(await DB.prepare('SELECT body FROM board_entries WHERE id=?').bind(entry.id).first('body'),JSON.stringify({quantity:'2',unit:'kg'}));
});


test('authored leadership topics keep removal for the four fixed roles, never system or custom leads',async t=>{
 const {ok,request}=await fixture(t);
 for(const actor of ['owner','manager','kitchen','bar']){
  const topic=await ok('manager','topic',{id:id(),title:'Синтетическая тема руководства',area:'all',kind:'lead'});
  const state=await ok(actor,'state?chat=1'),room=state.rooms.find(r=>r.id===topic.id);
  assert.equal(room.author,'manager');assert.equal(room.workspace,'brew');assert.equal(chatRemovalKind(room,state.viewer),'delete');
  for(const denied of ['staff','sous','custom'])assert.notEqual((await request(denied,'topic/removal?id='+topic.id)).status,200);
  for(const system of ['lead:brew:news','announcements'])assert.notEqual((await request(actor,'topic/removal?id='+system)).status,200);
  const info=await ok(actor,'topic/removal?id='+topic.id),remove={id:topic.id,confirm:topic.id,through_seq:info.through_seq};
  await ok(actor,'topic/remove',remove);await ok(actor,'topic/remove',remove);
 }
 assert.equal(chatRemovalKind({id:'lead:system',kind:'lead',workspace:'brew',author:null},{role:'manager',profile:defaultRoles.manager,staff_access:true,active_format:'brew'}),null);
});

test('writeoff history keeps precise before and after measures once per successful revision',async t=>{
 const {DB,ok}=await fixture(t),entry={id:id(),branch:'kirova',item:'Проба',quantity:'0,125',unit:'kg'};
 await ok('staff','writeoffs',entry);
 const change={...entry,quantity:'0,375',revision:''};
 await ok('manager','writeoffs/edit',change);await ok('manager','writeoffs/edit',change);
 const rows=(await DB.prepare("SELECT author,body FROM board_entries WHERE kind='writeoff-history' AND branch=?").bind(entry.id).all()).results;
 assert.equal(rows.length,1);assert.equal(rows[0].author,'manager');
 const {before,after}=JSON.parse(rows[0].body);
 assert.deepEqual(before.data,{quantity:'0.125',unit:'kg'});assert.deepEqual(after.data,{quantity:'0.375',unit:'kg'});
});

test('first unread in long private topics is personal and independent of receipts, older clients and notifications',async t=>{
 const {DB,ok,request,join}=await fixture(t);await join('peer');await join('second');
 const group=await ok('staff','direct/group',{id:id(),title:'Пример',members:['peer','second']});
 const child=await ok('staff','group-topic',{id:id(),parent_id:group.id,title:'Тест',emoji:'📋'});
 const topic_id=child.id;
 for(let i=1;i<=145;i++)await DB.prepare("INSERT INTO messages(topic_id,author,body,created_at,token,region) VALUES(?,'staff',?,?,?,'global')").bind(topic_id,String(i),Date.now(),id()).run();
 const rows=(await DB.prepare('SELECT seq FROM messages WHERE topic_id=? ORDER BY seq').bind(topic_id).all()).results;
 const open=()=>ok('peer','thread?open=unread&id='+topic_id);
 const count=async()=> (await ok('peer','state?chat=1')).rooms.find(r=>r.id===topic_id).unread;
 const read=async(n,marker)=>ok('peer','read',{topic_id,seq:rows[n-1].seq,marker});
 await read(19);const page=await open();
 assert.equal(page.first_unread,rows[19].seq);assert(page.messages.some(m=>m.seq===page.first_unread));
 assert.equal(page.more_after,true);
 const path='thread?id='+topic_id+'&after=';
 const next=await ok('peer',path+page.messages.at(-1).seq),last=await ok('peer',path+next.messages.at(-1).seq);
 assert.equal(next.more_after,true);assert.equal(last.more_after,false);
 assert.deepEqual([...page.messages,...next.messages.slice(1),...last.messages.slice(1)].map(m=>m.seq),rows.map(m=>m.seq));
 assert.equal(await count(),126);assert.equal((await ok('peer','thread?id='+topic_id)).messages.at(-1).seq,rows.at(-1).seq);
 await read(145);assert.equal((await open()).first_unread,null);
 const mark=(n,enabled=true)=>ok('peer','message/unread',{topic_id,seq:rows[n-1].seq,enabled});
 const notifications=async()=>DB.prepare("SELECT COUNT(*) n FROM message_mentions").first('n');
 const initial=await notifications(),a=await mark(40);await read(145);
 assert.equal(await count(),1);assert.equal(await notifications(),initial);
 const b=await mark(20);await read(145,a.marker.signature);
 assert.deepEqual((await open()).marker,b.marker);assert.equal((await open()).read_through,rows.at(-1).seq);
 assert.equal((await request('manager','message/unread',{topic_id,seq:rows[1].seq,enabled:true})).status,404);
 await read(23,b.marker.signature);assert.equal(await count(),0);
 await mark(40);await mark(40,false);assert.equal(await count(),0);
 assert.equal((await ok('second','thread?open=unread&id='+topic_id)).first_unread,rows[0].seq);
});

test('local role edits, assignments, archive and approval boundaries cover both formats',async t=>{
 const {DB,ok,request,join}=await fixture(t);
 await join('festival','barista','fest');await join('dual');
 await ok('owner','role',{id:'dual',role:'barista',dual_access:true});
 const global=await ok('owner','role/profile',{id:'custom:'+id(),title:'Общая должность',area:'all',lead:false,permissions:[],version:0});
 for(const [actor,target,other,format] of [['sous','staff','fest','brew'],['fest','festival','manager','fest']]){
   const local={id:'custom:'+id(),title:'Смена '+format,area:'all',lead:false,permissions:['invoices.upload'],version:0,permission_matrix:2};
   await ok(actor,'role/profile',local);
   const get=async()=>(await ok(actor,'account/staff-profile?id='+target)).person;
   const catalog=(await ok(actor,'account/owner-directory')).role_catalog;
   assert.equal(catalog[local.id].workspace,format);
   assert.equal((await ok('owner','staff/applications')).role_formats[local.id],format);
   const otherFormat=format==='brew'?'fest':'brew';
   for(const forbidden of [otherFormat,'both']){
     const proposal={id:target,status:'approved',role:local.id,format:forbidden};
     assert.equal((await request('owner','staff/decision',proposal)).status,400);
   }
   assert.equal((await ok(other,'account/owner-directory')).role_catalog[local.id],undefined);
   for(const forbidden of [global.id,'manager','sousChef']){
     assert.equal((await request(actor,'role/profile',{...local,id:forbidden})).status,403);
   }
   for(const forbidden of [actor,'owner','dual']){
     assert.notEqual((await request(actor,'account/staff-profile?id='+forbidden)).status,200);
   }
   await ok(actor,'account/staff-profile',{...fields(await get()),role:local.id});
   assert.equal((await ok(target,'state')).viewer.role,local.id);
   await ok(actor,'role/profile',{...local,title:local.title+' новая',version:1});
   assert.equal((await ok(target,'state')).viewer.profile.title,local.title+' новая');
   assert.equal((await request(other,'role/profile',{...local,version:2})).status,403);
   assert.equal((await request('owner','role',{id:'dual',role:local.id})).status,403);
   assert.equal((await request('owner','role',{id:other,role:local.id})).status,403);
   const archive={id:local.id,version:2,archived:true,confirm_title:local.title+' новая',confirm_type:'Пользовательская роль'};
   assert.equal((await request(actor,'role/archive',archive)).status,409);
   await ok(actor,'account/staff-profile',{...fields(await get()),role:'cook'});
   await ok(actor,'role/archive',archive);
   assert.equal((await ok(actor,'account/owner-directory')).role_catalog[local.id],undefined);
   assert.equal((await request(other,'role/archive',{...archive,version:3,archived:false})).status,403);
   await ok(actor,'role/archive',{...archive,version:3,archived:false});
   assert.equal((await ok(actor,'account/owner-directory')).role_catalog[local.id].version,4);
   const history=(await DB.prepare("SELECT title,body FROM board_entries WHERE kind='staff-history' AND branch=? ORDER BY rowid").bind(local.id).all()).results;
   assert.deepEqual(history.map(r=>r.title),['role-save','role-save','role-archive','role-restore']);
   assert(history.every(r=>!r.body));
 }
});

test('default viewing roles can send ordinary personal text only and an explicit restriction stays binding',async t=>{
 const {DB,ok,request,join}=await fixture(t);
 for(const [actor,role,format] of [['other','other','brew'],['tech','techSpecialist','fest']]){
   await join(actor,role,format);
   const peer=format==='brew'?'staff':'fest';
   const info=(await ok(actor,'account/contact?id='+peer)).person;
   assert.equal(info.id,peer);assert.equal(info.role,undefined);assert.equal(info.is_owner,undefined);
   const {id:room}=await ok(actor,'direct',{person_id:peer});
   const body={topic_id:room,body:'Синтетическое личное сообщение',token:id()};
   const sent=await ok(actor,'message',body);
   assert.equal((await ok(peer,'thread?id='+room)).messages[0].seq,sent.seq);
   assert.equal((await request('sous','thread?id='+room)).status,404);
   for(const extra of [{topic_id:'handover'},{material_id:'open-bar'},{body:'[[sticker:test]]'}])
     assert.notEqual((await request(actor,'message',{...body,...extra,token:id()})).status,200);
   for(const path of ['direct/scheduled','voice-message','video-message','chat-file-message','message/reaction','chat/forward'])
     assert.equal((await request(actor,path,path.endsWith('-message')?new FormData():body)).status,403);
   await ok('owner','role/profile',{...defaultRoles[role],participates:false,permission_matrix:2});
   assert.equal((await request(actor,'message',{...body,token:id()})).status,403);
   assert.equal((await request(actor,'direct',{person_id:peer})).status,403);
   assert.equal(await DB.prepare('SELECT COUNT(*) n FROM messages WHERE topic_id=?').bind(room).first('n'),1);
 }
});

test('journal totals follow the single active revision, even across a move, duplicate and withdrawal',async t=>{
 const {DB,ok,request}=await fixture(t);
 const entry={id:id(),branch:'kirova',item:'Проба',quantity:'1,250',unit:'kg'};
 await ok('staff','writeoffs',entry);
 const total=async()=>Promise.all(['kirova','essentuki'].map(async branch=>(await ok('staff','writeoffs?branch='+branch)).entries
   .reduce((sum,r)=>sum-Number(r.quantity),0)));
 assert.deepEqual(await total(),[-1.25,0]);
 const change={...entry,branch:'essentuki',quantity:'0,750',revision:''};
 const updated=await ok('staff','writeoffs/edit',change);
 assert.deepEqual(await ok('staff','writeoffs/edit',change),updated);
 assert.deepEqual(await total(),[0,-0.75]);
 assert.equal((await request('staff','writeoffs/remove',{id:entry.id,revision:''})).status,409);
 await ok('manager','writeoffs/remove',updated);await ok('manager','writeoffs/remove',updated);
 assert.deepEqual(await total(),[0,0]);
 const rows=(await DB.prepare("SELECT * FROM board_entries WHERE kind='writeoff-history' AND branch=?").bind(entry.id).all()).results;
 assert.equal(rows.length,2);
 const removed=rows.find(r=>r.area==='remove'),snapshot=JSON.parse(removed.body);
 assert.equal(removed.author,'manager');assert.equal(snapshot.before.author,'staff');
 assert.equal(snapshot.after.data.quantity,'0.75');assert.equal(snapshot.before.branch,'essentuki');
 assert.equal(snapshot.after.status,'writeoff-archive');
});

test('invoice edits are scoped, versioned and refuse foreign authors and hidden points',async t=>{
 const {DB,ok,request}=await fixture(t),key=id();
 await DB.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES(?,'invoices','','kirova','2026-01-01','Первый','','staff',1,'ready','','brew')").bind(key).run();
 const edit={id:key,revision:'',branch:'essentuki',day:'2026-02-01',title:'Второй',body:'Правка'};
 for(const actor of ['kitchen','bar','custom','sous','fest'])assert.equal((await request(actor,'invoice-edit',edit)).status,403);
 assert.equal((await request('manager','invoice-edit',{...edit,branch:'none'})).status,400);
 assert.equal((await request('manager','invoice-edit',{...edit,files:[]})).status,400);
 const saved=await ok('manager','invoice-edit',edit);
 assert.deepEqual(await ok('manager','invoice-edit',edit),saved);
 assert.equal((await request('staff','invoice-edit',edit)).status,409);
 const row=await DB.prepare('SELECT * FROM board_entries WHERE id=?').bind(key).first();
 assert.equal(row.author,'staff');assert.equal(row.created_at,1);assert.equal(row.area,'');assert.equal(row.branch,'essentuki');
 const history=await DB.prepare("SELECT * FROM board_entries WHERE kind='invoice-history' AND branch=?").bind(key).first();
 assert.equal(history.author,'manager');assert.equal(JSON.parse(history.body).before.title,'Первый');
 for(const route of ['invoice-archive?branch=essentuki','invoice-folders','writeoffs?view=folders'])assert.equal((await request('fest',route)).status,403);
});
