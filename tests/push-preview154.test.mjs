import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {renderAndroidNotice} from '../src/server/android-push.js';

const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
const event={kind:'message',seq:1,path:'/#topics/test?message=1',preview:{sender:'UNTRUSTED',text:'STALE'}};
const fresh={keep:[0],notices:[{index:0,title:'Synthetic sender',body:'Fresh synthetic text'}]};
function worker({permission,reply=()=>Response.json(fresh),tray=[],visible=false,timers=false,abort=false}={}){
  const handlers={},shown=[],posted=[],requests=[],budgets=[],closed=[];
  let now=0;
  const self={location:{origin:'https://desk.test'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{getNotifications:async()=>tray,showNotification:async(title,options)=>shown.push({title,...options})},
    clients:{matchAll:async()=>[{url:'https://desk.test/',visibilityState:visible?'visible':'hidden',postMessage:e=>posted.push(e)}]}};
  const context={self,URL,crypto:webcrypto,Date:class extends Date{static now(){return now;}},
    fetch:async(url,options)=>{requests.push({url,body:JSON.parse(options.body),options});return reply(requests.length,requests.at(-1));}};
  if(permission!==undefined)context.Notification=permission;
  if(abort)context.AbortController=AbortController;
  if(timers){context.setTimeout=(fn,ms)=>{if(ms!==175)budgets.push(ms);return setTimeout(()=>{now+=ms;fn();},ms/100);};context.clearTimeout=clearTimeout;}
  runInNewContext(source,context);
  return {shown,posted,requests,budgets,closed,push:async(message=event)=>{let pending;handlers.push({data:{json:()=>message},waitUntil:p=>pending=p});await pending;}};
}
function privateShown(w){assert.equal(w.shown.length,1);assert.equal(w.shown[0].title,fresh.notices[0].title);assert.equal(w.shown[0].body,fresh.notices[0].body);assert.doesNotMatch(JSON.stringify(w.shown),/UNTRUSTED|STALE|preview/);assert.doesNotMatch(JSON.stringify(w.requests),/UNTRUSTED|STALE|preview/);}
for(const [name,permission] of [['absent',undefined],['throwing',{get permission(){throw Error('unavailable');}}],['granted',{permission:'granted'}]]){
  test(`server preview survives ${name} Notification API`,async()=>{const w=worker({permission});await w.push();privateShown(w);assert.equal(w.posted.length,1);assert.equal(w.shown[0].tag,'okta-chat-1');assert.equal(w.shown[0].silent,false);});
}
for(const permission of ['denied','default'])test(`explicit ${permission} keeps generic text`,async()=>{const w=worker({permission:{permission}});await w.push();assert.notEqual(w.shown[0].body,fresh.notices[0].body);assert.doesNotMatch(JSON.stringify(w.shown),/STALE/);});
for(const failure of ['network',502,503,504])test(`one immediate current-only retry after ${failure}`,async()=>{
  const tray=Array.from({length:105},(_,i)=>({data:{kind:'okta-chat',room:'test',seq:i+2},close(){}}));
  const w=worker({tray,visible:true,reply:n=>{if(n===1){if(failure==='network')throw Error('network');return new Response(null,{status:failure});}return Response.json(fresh);}});
  await w.push();privateShown(w);assert.equal(w.requests.length,2);assert.equal(w.requests[0].body.events.length,100);assert.equal(w.requests[1].body.events.length,1);assert.equal(w.posted.length,1);assert.equal(w.shown[0].silent,true);
});
for(const status of [401,403,429])test(`${status} has no retry`,async()=>{
  let closed=0;const w=worker({tray:[{data:{kind:'okta-chat',room:'test',seq:2},close(){closed++;}}],reply:()=>new Response(null,{status})});
  await w.push();assert.equal(w.requests.length,1);assert.equal(w.shown.length,1);if(status!==429){assert.equal(closed,1);assert.equal(w.posted.length,0);assert.equal(w.shown[0].title,'Okta-Desk');}else assert.equal(w.posted.length,1);
});
test('read result clears old cards and never retries or shows detailed text',async()=>{
  let closed=0;const w=worker({tray:[{data:{kind:'okta-chat',room:'test',seq:2},close(){closed++;}}],reply:()=>Response.json({keep:[],notices:fresh.notices})});
  await w.push();assert.equal(closed,1);assert.equal(w.requests.length,1);assert.equal(w.posted.length,0);assert.equal(w.shown[0].title,'Okta-Desk');
});
for(const [name,result] of [['null',null],['invalid keep',{keep:[2],notices:fresh.notices}],['no current keep',{keep:[1],notices:fresh.notices}],['duplicate notice',{keep:[0],notices:[...fresh.notices,...fresh.notices]}],['wrong type',{keep:[0],notices:[{index:0,title:{},body:'bad'}]}],['null notice',{keep:[0],notices:[null]}],['blank body',{keep:[0],notices:[{index:0,title:'title',body:'  '}]}]])test(`malformed ${name} cannot reveal text`,async()=>{
  const w=worker({reply:()=>Response.json(result)});await w.push();assert.equal(w.requests.length,1);assert.equal(w.shown.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);
});
test('malformed JSON is not retried',async()=>{const w=worker({reply:()=>new Response('{')});await w.push();assert.equal(w.requests.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);});
test('second failure ends retry and preserves generic fallback',async()=>{const w=worker({reply:()=>{throw Error('offline');}});await w.push();assert.equal(w.requests.length,2);assert.equal(w.shown.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);});
for(const phase of ['fetch','json'])test(`bounded ${phase} timeout retries once without AbortController`,async()=>{
  const w=worker({timers:true,reply:()=>phase==='fetch'?new Promise(()=>{}):{ok:true,status:200,json:()=>new Promise(()=>{})}});
  await w.push();assert.equal(w.requests.length,2);assert.deepEqual(w.budgets.filter(ms=>ms!==300),[2500,2000]);assert.equal(w.shown.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);
});
test('fast success clears deadline and does not wait or retry with AbortController',async()=>{const w=worker({timers:true,abort:true});await w.push();privateShown(w);assert.equal(w.requests.length,1);assert.equal(w.requests[0].options.signal.aborted,false);assert.deepEqual(w.budgets.filter(ms=>ms!==300),[2500]);});
test('broken old records are omitted while valid old records are cleaned',async()=>{
  let closed=0;const tray=[null,{data:{event:{kind:'message',seq:2}}},{get data(){throw Error('broken');}},{data:{kind:'okta-chat',seq:2,room:'test'},close(){closed++;}}];
  const w=worker({tray});await w.push();privateShown(w);assert.equal(w.requests[0].body.events.length,2);assert.equal(closed,1);
});
test('duplicate receipt uses fresh server text once without another sound or postMessage',async()=>{
  const w=worker({tray:[{data:{kind:'okta-chat',seq:1,room:'test'},close(){}}]});await w.push();privateShown(w);assert.equal(w.shown[0].silent,true);assert.equal(w.posted.length,0);
});
test('real renderer respects preview setting and read state with unavailable worker API',async t=>{
  const DB=database();t.after(()=>DB.close());
  for(const id of ['reader','writer']){
    await DB.prepare("INSERT INTO members(id,name,role,role_confirmed,joined_at,home_format,active_format) VALUES(?,?,'member',1,1,'brew','brew')").bind(id,id).run();await approveFixture(DB,id);
  }
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('test','Synthetic room','','bar',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(1,'synthetic','test','writer','Synthetic fresh body','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(1,'reader','message')").run();
  const reply=async(_n,request)=>{
    const notice=await renderAndroidNotice(DB,{member_id:'reader',role:'member',active_format:'brew'},request.body.events[0],Date.now());
    return Response.json({keep:notice?[0]:[],notices:notice?[{index:0,title:notice.title,body:notice.body}]:[]});
  };
  // Match the server's existing per-account preview setting, without enabling a device.
  const generic=worker({reply});await generic.push();assert.notEqual(generic.shown[0].body,'Synthetic fresh body');
  await DB.prepare("INSERT INTO settings(id) VALUES('push-preview/'||hex('reader'))").run();
  const detailed=worker({reply,permission:{get permission(){throw Error('unavailable');}}});await detailed.push();assert.equal(detailed.shown[0].body,'Synthetic fresh body');
  await DB.prepare("UPDATE message_mentions SET read_at=1 WHERE message_seq=1").run();
  const read=worker({reply});await read.push();assert.equal(read.shown[0].title,'Okta-Desk');assert.equal(read.posted.length,0);assert.equal(read.requests.length,1);
});

test('immediate connection failure lets the network recover before one retry',async()=>{
  const w=worker({timers:true,reply:n=>{if(n===1)throw Error('offline');return Response.json(fresh);}});
  await w.push();privateShown(w);assert.deepEqual(w.budgets.filter(ms=>ms!==300),[2500,200,2500]);assert.equal(w.requests.length,2);
});
test('interrupted JSON consumption retries current delivery',async()=>{
  const w=worker({reply:n=>n===1?{ok:true,status:200,json:async()=>{throw new TypeError('terminated');}}:Response.json(fresh)});
  await w.push();privateShown(w);assert.equal(w.requests.length,2);
});
for(const failure of ['network',503])test(`legacy ${failure} failure never retries`,async()=>{
  const w=worker({reply:n=>{if(n===1)return new Response(null,{status:404});if(failure==='network')throw Error('offline');return new Response(null,{status:failure});}});
  await w.push();assert.equal(w.requests.length,2);assert.equal(w.requests[1].url,'/api/activity/notifications');assert.notEqual(w.shown[0].body,fresh.notices[0].body);
});
test('window enumeration failure still renders the verified notification',async()=>{
  const handlers={},shown=[];
  const self={location:{origin:'https://desk.test'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{getNotifications:async()=>[],showNotification:async(title,options)=>shown.push({title,...options})},clients:{matchAll:async()=>{throw Error('unavailable');}}};
  runInNewContext(source,{self,URL,fetch:async()=>Response.json(fresh)});
  let pending;handlers.push({data:{json:()=>event},waitUntil:p=>pending=p});await pending;
  assert.equal(shown.length,1);assert.equal(shown[0].body,fresh.notices[0].body);
});

function countedCard(seq,room='test'){
  let closes=0;
  return {tag:'okta-chat-'+seq,title:'Synthetic private title',body:'Synthetic private body',data:{kind:'okta-chat',room,seq},close(){closes++;},get closes(){return closes;}};
}
for(const legacy of [false,true])test(`confirmed current-only retry denial closes matching old cards with legacy=${legacy}`,async()=>{
  const duplicate=countedCard(5),other=countedCard(6),wrongRoom=countedCard(5,'other');
  const beyond=countedCard(5);
  const tray=[duplicate,other,wrongRoom,...Array.from({length:100},(_,i)=>countedCard(i+10)),beyond];
  const w=worker({tray,reply:n=>n===1?new Response(null,{status:503}):legacy&&n===2?new Response(null,{status:404}):Response.json({keep:[],...(legacy?{}:{notices:[]})})});
  await w.push({...event,seq:5,path:'/#topics/test?message=5'});
  assert.equal(w.requests.length,legacy?3:2);assert.equal(w.requests[0].body.events.length,100);assert.equal(w.requests[1].body.events.length,1);
  if(legacy)assert.deepEqual(w.requests[2].body.notifications,[{seq:5,room:'test'}]);
  assert.equal(duplicate.closes,1);assert.equal(beyond.closes,1);assert.equal(other.closes,0);assert.equal(wrongRoom.closes,0);
  assert.ok(tray.slice(3,-1).every(card=>card.closes===0));assert.equal(w.posted.length,0);assert.equal(w.shown.length,1);assert.equal(w.shown[0].title,'Okta-Desk');
});
test('direct successful reconciliation closes a rejected duplicate exactly once',async()=>{
  const duplicate=countedCard(5),other=countedCard(6);
  const w=worker({tray:[duplicate,other],reply:()=>Response.json({keep:[2],notices:[]})});
  await w.push({...event,seq:5,path:'/#topics/test?message=5'});
  assert.equal(w.requests.length,1);assert.equal(duplicate.closes,1);assert.equal(other.closes,0);assert.equal(w.posted.length,0);
});
for(const uncertain of ['503','network','malformed'])test(`uncertain retry ${uncertain} leaves old matching cards alone`,async()=>{
  const duplicate=countedCard(5),other=countedCard(6);
  const w=worker({tray:[duplicate,other],reply:n=>{
    if(n===1||uncertain==='503')return new Response(null,{status:503});
    if(uncertain==='network')throw Error('offline');
    return Response.json({keep:[1],notices:[]});
  }});
  await w.push({...event,seq:5,path:'/#topics/test?message=5'});
  assert.equal(w.requests.length,2);assert.equal(duplicate.closes,0);assert.equal(other.closes,0);assert.equal(w.shown.length,1);
});

for(const legacy of [false,true])test(`direct denial closes beyond-batch duplicates exactly once with legacy=${legacy}`,async()=>{
  const inside=countedCard(1),beyond=countedCard(1),wrongRoom=countedCard(1,'other');
  const unrelated=Array.from({length:98},(_,i)=>countedCard(i+10));
  const tray=[inside,...unrelated,beyond,wrongRoom];
  const w=worker({tray,reply:n=>{
    if(legacy&&n===1)return new Response(null,{status:404});
    return Response.json({keep:Array.from({length:98},(_,i)=>i+2),...(legacy?{}:{notices:[]})});
  }});
  await w.push();
  assert.equal(w.requests.length,legacy?2:1);assert.equal(w.requests[0].body.events.length,100);
  if(legacy)assert.equal(w.requests[1].body.notifications.length,100);
  assert.equal(inside.closes,1);assert.equal(beyond.closes,1);assert.equal(wrongRoom.closes,0);assert.ok(unrelated.every(card=>card.closes===0));
  assert.equal(w.posted.length,0);assert.equal(w.shown.length,1);assert.equal(w.shown[0].title,'Okta-Desk');
});
