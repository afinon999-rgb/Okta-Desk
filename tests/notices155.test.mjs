import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {editChatMessage,reconcileChatNotifications,mentionFeed} from '../src/server/mentions.js';
import {browserDeadline,refreshNotificationWorker} from '../src/client/browser-deadline.js';
import {notificationWorker,enableDevice} from '../src/client/push-subscription.js';
import {api} from '../src/client/api.js';
import {renderAndroidNotice} from '../src/server/android-push.js';

const flush=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};
async function fixture(t){
  const DB=database();t.after(()=>DB.close());
  for(const id of ['author','peer','ordinary','already-read']){
    await DB.prepare("INSERT INTO members(id,name,role,role_confirmed,home_format,active_format,joined_at) VALUES(?,?,'barista',1,'brew','brew',1)").bind(id,id).run();
    await approveFixture(DB,id);
  }
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('room','Synthetic room','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(1,'synthetic-edit','room','author','original','domodedovo',?)").bind(Date.now()).run();
  await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('peer')||'/room')").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind,read_at) VALUES(1,'ordinary','message',NULL),(1,'already-read','message',10)").run();
  const v={id:'author',role:'barista',active_format:'brew',home_format:'brew',region:'domodedovo'},topic={id:'room',kind:'topic',region:'both'};
  const edit=(ids,db=DB)=>{const body=ids.length?ids.map(id=>'@'+id).join(' '):'plain';let start=0;
    return editChatMessage(db,v,topic,{seq:1,body,mentions:ids.map(id=>{const span={id,label:id,start};start+=id.length+2;return span;})});};
  return {DB,edit};
}

test('edit adds muted mentions once, demotes removal, retains ordinary unread and read history',async t=>{
  const {DB,edit}=await fixture(t);
  const before=Date.now();
  assert.deepEqual((await edit(['peer','ordinary','already-read'])).recipients,['peer']);
  const fresh=(await mentionFeed(DB,{id:'peer'},null,true)).items[0];
  assert.ok(fresh.notice_at>=before);
  assert.equal((await mentionFeed(DB,{id:'ordinary'},null,true)).items[0].notice_at,0);
  assert.equal((await mentionFeed(DB,{id:'already-read'},null,true)).items.length,0);
  assert.deepEqual((await edit(['peer','ordinary','already-read'])).recipients,[]);
  assert.equal((await DB.prepare("SELECT read_at FROM message_mentions WHERE member_id='already-read'").first()).read_at,10);
  await edit([]);
  assert.deepEqual(await reconcileChatNotifications(DB,{id:'peer'},{notifications:[{seq:1,room:'room'}]}),{keep:[]});
  assert.deepEqual(await reconcileChatNotifications(DB,{id:'ordinary'},{notifications:[{seq:1,room:'room'}]}),{keep:[0]});
  await DB.prepare("UPDATE message_mentions SET read_at=20 WHERE member_id='peer'").run();
  assert.deepEqual((await edit(['peer'])).recipients,[]);
  assert.equal(await DB.prepare("SELECT read_at FROM message_mentions WHERE member_id='peer'").first('read_at'),20);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE '%/notice/%'").first('n'),0);
});
test('muted message read before an added mention cannot resurrect an unread alert',async t=>{
  const {DB,edit}=await fixture(t);
  await DB.prepare("INSERT INTO regional_reads(topic_id,member_id,region,through_seq) VALUES('room','peer','domodedovo',1)").run();
  assert.deepEqual((await edit(['peer'])).recipients,[]);
  assert.ok(await DB.prepare("SELECT read_at FROM message_mentions WHERE member_id='peer'").first('read_at'));
});
for(const race of ['message','author-format','recipient-access'])test('edit checks transaction race '+race,async t=>{
  const {DB,edit}=await fixture(t);let changed=false;
  const db={prepare:DB.prepare,batch:async statements=>{
    if(!changed){changed=true;
      if(race==='message')await DB.prepare("UPDATE messages SET body='concurrent'").run();
      if(race==='author-format')await DB.prepare("UPDATE members SET active_format='fest' WHERE id='author'").run();
      if(race==='recipient-access')await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='peer'").run();
    }
    return DB.batch(statements);
  }};
  if(race==='recipient-access')assert.deepEqual((await edit(['peer'],db)).recipients,[]);
  else await assert.rejects(edit(['peer'],db),{status:409});
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM message_mentions WHERE member_id='peer'").first('n'),0);
});

function worker(tray=[],rejectWindows=false){
  const handlers={},opened=[];let closed=0;
  const self={location:{origin:'https://desk.test'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{getNotifications:async()=>tray},clients:{matchAll:async()=>{if(rejectWindows)throw Error('suspended');return [];},openWindow:async url=>opened.push(url)}};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL});
  async function dispatch(name,event){let completion;handlers[name]({...event,waitUntil:p=>completion=p});await completion;}
  return {opened,dispatch};
}
test('worker reads only matching region, retains ambiguous legacy records and handles global direct rooms',async()=>{
  const closed=[];
  const card=(id,region,room='room')=>({data:{kind:'okta-chat',room,seq:id,...region&&{path:'/#topics/'+room+'?'+(region==='global'?'view=direct':'region='+region)+'&message='+id}},close:()=>closed.push(id)});
  const w=worker([card(1,'domodedovo'),card(2,'kmv'),card(3,null),card(4,'global','direct'),card(5,'global','private-group'),
    {data:{kind:'okta-chat',room:'announcements',seq:6,path:'/#topics/announcements?region=both&message=6'},close:()=>closed.push(6)}]);
  await w.dispatch('message',{data:{kind:'okta-chat-read',room:'room',seq:3,region:'kmv'}});
  assert.deepEqual(closed,[2]);
  await w.dispatch('message',{data:{kind:'okta-chat-read',room:'room',seq:3}});assert.deepEqual(closed,[2]);
  await w.dispatch('message',{data:{kind:'okta-chat-read',room:'direct',seq:4,region:'global'}});assert.deepEqual(closed,[2,4]);
  await w.dispatch('message',{data:{kind:'okta-chat-read',room:'private-group',seq:5,region:'global'}});assert.deepEqual(closed,[2,4,5]);
  await w.dispatch('message',{data:{kind:'okta-chat-read',room:'announcements',seq:6,region:'kmv'}});assert.deepEqual(closed,[2,4,5]);
});
test('notification click opens same-origin destination exactly once when window enumeration rejects',async()=>{
  const w=worker([],true);
  await w.dispatch('notificationclick',{notification:{data:{path:'/#topics/room?region=kmv&message=2'},close(){}}});
  assert.deepEqual(w.opened,['https://desk.test/#topics/room?region=kmv&message=2']);
  await w.dispatch('notificationclick',{notification:{data:{path:'https://other.test/'},close(){}}});assert.equal(w.opened.length,1);
});
for(const phase of ['registration','subscription','worker-ready'])test('browser deadline releases hanging '+phase+' without late enrollment',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});let finish;const late=new Promise(resolve=>finish=resolve),events=[];
  const container={getRegistration:()=>phase==='registration'?late:Promise.resolve(null),register:async()=>events.push('register'),ready:late};
  const pending=phase==='subscription'?enableDevice({pushManager:{getSubscription:()=>late}}, {},'mentions',async()=>events.push('bind'),()=>true):notificationWorker(container);
  const failure=assert.rejects(pending,/Браузер долго отвечает/);await flush();t.mock.timers.tick(12000);await failure;
  finish({active:{}});await flush();assert.deepEqual(events,phase==='worker-ready'?['register']:[]);
});
test('active own worker updates in background only once per interval, without registration or permission',async t=>{
  globalThis.location={origin:'https://desk.test'};t.after(()=>delete globalThis.location);let calls=0;
  const container={},reg={active:{scriptURL:'https://desk.test/sw.js'},update:async()=>calls++};
  refreshNotificationWorker(reg,container,1);refreshNotificationWorker(reg,container,2);await flush();assert.equal(calls,1);
  refreshNotificationWorker(reg,container,6*60*60*1000+2);await flush();assert.equal(calls,2);
  refreshNotificationWorker({...reg,active:{scriptURL:'https://desk.test/other.js'}},{},99999999);await flush();assert.equal(calls,2);
});
for(const route of ['push/device','push/android','push/test','activity/notifications'])for(const phase of ['fetch','body'])test('bounded notification POST '+route+' '+phase,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});let signal;
  t.mock.method(globalThis,'fetch',async(_url,options)=>{signal=options.signal;return phase==='fetch'?new Promise(()=>{}):{status:200,ok:true,json:()=>new Promise(()=>{})};});
  const pending=assert.rejects(api(route,{synthetic:true}),['push/test','activity/notifications'].includes(route)?/Не удалось завершить проверку/:/Не удалось подтвердить сохранение/);
  await flush();t.mock.timers.tick(20000);await pending;assert.equal(signal.aborted,true);
});

for(const [route,mode] of [['push/device','status'],['push/android','status'],['push/android','test-status']])test('status deadline describes verification for '+route+' '+mode,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(globalThis,'fetch',async()=>({status:200,ok:true,json:()=>new Promise(()=>{})}));
  const pending=assert.rejects(api(route,{mode}),/Не удалось завершить проверку/);await flush();t.mock.timers.tick(20000);await pending;
});

test('stale message and mention events render current kind while preserving direct and news categories',async t=>{
 const {DB,edit}=await fixture(t);const device={member_id:'ordinary'};
 const event={kind:'message',seq:1,path:'/#topics/room?region=domodedovo&message=1'};
 await edit(['ordinary']);assert.match((await renderAndroidNotice(DB,device,event,Date.now())).title,/упомянули/);
 await edit([]);assert.match((await renderAndroidNotice(DB,device,{...event,kind:'mention'},Date.now())).title,/Новое сообщение/);
 for(const category of ['direct','news'])assert.match((await renderAndroidNotice(DB,device,{...event,category},Date.now())).title,category==='direct'?/Личное сообщение/:/Новость/);
});

test('182: a rejected worker check can recover without a six-hour wait or extra polls',async t=>{
  globalThis.location={origin:'https://desk.test'};t.after(()=>delete globalThis.location);
  let calls=0;
  const container={},reg={active:{scriptURL:'https://desk.test/sw.js'},async update(){if(++calls===1)throw new TypeError();}};
  for(const now of [1,2,299999]){refreshNotificationWorker(reg,container,now);await flush();}
  assert.equal(calls,1);
  for(const now of [300001,300002,900001]){refreshNotificationWorker(reg,container,now);await flush();}
  assert.equal(calls,2);
});
