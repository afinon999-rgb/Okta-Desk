import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {handleApi} from '../src/server/api.js';
import {previewBinding} from '../src/server/push-preview-binding.js';

const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
const event={kind:'message',seq:1,path:'/#topics/test?message=1',preview:{sender:'UNTRUSTED',text:'STALE'}};
const subscription={endpoint:'https://web.push.apple.com/synthetic-preview154',keys:{p256dh:'B'+'a'.repeat(86),auth:'a'.repeat(22)}};
const device={member_id:'reader',endpoint:subscription.endpoint,...subscription.keys};
const proofBytes=await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([device.endpoint,device.p256dh,device.auth])));
event.previewBinding=await previewBinding({OKTA_PUSH_PRIVATE_KEY:'synthetic-preview154-fixture'},device,event);
const fresh={keep:[0],notices:[{index:0,title:'Synthetic sender',body:'Fresh synthetic text',previewVerified:true}]};
function worker({permission,reply,badges,tray=[],visible=false,timers=false,abort=false}={}){
  const handlers={},shown=[],posted=[],requests=[],budgets=[],closed=[];
  let now=0;
  const self={location:{origin:'https://desk.test'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{pushManager:{getSubscription:async()=>({toJSON:()=>subscription})},getNotifications:async()=>tray,showNotification:async(title,options)=>shown.push({title,...options})},
    clients:{matchAll:async()=>[{url:'https://desk.test/',visibilityState:visible?'visible':'hidden',postMessage:e=>posted.push(e)}]}};
  if(badges)self.navigator={setAppBadge:n=>badges.push(n),clearAppBadge:()=>badges.push(0)};
  const context={self,URL,crypto:{randomUUID:()=>webcrypto.randomUUID(),subtle:{digest:async(algorithm,bytes)=>{assert.equal(algorithm,'SHA-256');assert.equal(new TextDecoder().decode(bytes),JSON.stringify([device.endpoint,device.p256dh,device.auth]));return proofBytes;}}},TextEncoder,Date:class extends Date{static now(){return now;}},
    fetch:async(url,options)=>{requests.push({url,body:JSON.parse(options.body),options,shown:shown.length});return reply?reply(requests.length,requests.at(-1)):Response.json(requests.at(-1).body.preview===false?{keep:[],notices:[]}:fresh);}};
  if(permission!==undefined)context.Notification=permission;
  if(abort)context.AbortController=AbortController;
  if(timers){context.setTimeout=(fn,ms)=>{if(ms!==175)budgets.push(ms);return setTimeout(()=>{now+=ms;fn();},ms/100);};context.clearTimeout=clearTimeout;}
  runInNewContext(source,context);
  return {reset:()=>handlers.message({data:{kind:'okta-badge-reset'}}),shown,posted,requests,budgets,closed,now:()=>now,elapse:ms=>{now+=ms;},push:async(message=event)=>{let pending;handlers.push({data:{json:()=>message},waitUntil:p=>pending=p});await pending;}};
}
function privateShown(w){
 assert.equal(w.shown.length,1);assert.equal(w.shown[0].title,fresh.notices[0].title);assert.equal(w.shown[0].body,fresh.notices[0].body);
 assert.doesNotMatch(JSON.stringify(w.shown),/UNTRUSTED|STALE/);assert.doesNotMatch(JSON.stringify(w.requests),/UNTRUSTED|STALE/);
 assert.equal(Object.hasOwn(w.shown[0].data.event,'preview'),false);
 for(const field of [subscription.endpoint,subscription.keys.p256dh,subscription.keys.auth]){assert.equal(JSON.stringify(w.shown).includes(field),false);assert.equal(JSON.stringify(w.requests).includes(field),false);}
 assert.equal(w.requests[0].body.events[0].previewBinding,event.previewBinding);assert.match(w.requests[0].body.subscriptionProof,/^[a-f0-9]{64}$/);
}
for(const [name,permission] of [['absent',undefined],['throwing',{get permission(){throw Error('unavailable');}}],['granted',{permission:'granted'}]]){
  test(`server preview survives ${name} Notification API`,async()=>{const w=worker({permission});await w.push();privateShown(w);assert.equal(w.posted.length,1);assert.equal(w.shown[0].tag,'okta-chat-1');assert.equal(w.shown[0].silent,false);});
}
for(const permission of ['denied','default'])test(`explicit ${permission} keeps generic text`,async()=>{const w=worker({permission:{permission}});await w.push();assert.notEqual(w.shown[0].body,fresh.notices[0].body);assert.doesNotMatch(JSON.stringify(w.shown),/STALE/);});
for(const failure of ['network',502,503,504])test(`one current-only retry after ${failure}`,async()=>{
  const tray=Array.from({length:105},(_,i)=>({data:{kind:'okta-chat',room:'test',seq:i+2},close(){}}));
  const w=worker({tray,visible:true,reply:n=>{if(n===1){if(failure==='network')throw Error('network');return new Response(null,{status:failure});}return Response.json(fresh);}});
  await w.push();privateShown(w);assert.equal(w.requests.length,3);assert.equal(w.requests[0].body.events.length,1);assert.equal(w.requests[1].body.events.length,1);assert.equal(w.requests[2].body.events.length,100);assert.equal(w.requests[2].body.preview,false);assert.equal(w.requests[2].shown,1);assert(!w.requests[2].body.events.some(e=>e.seq===1));assert.equal(w.posted.length,1);assert.equal(w.shown[0].silent,true);
});
for(const status of [401,403,429])test(`${status} has no retry`,async()=>{
  let closed=0;const w=worker({tray:[{data:{kind:'okta-chat',room:'test',seq:2},close(){closed++;}}],reply:()=>new Response(null,{status})});
  await w.push();assert.equal(w.requests.length,1);assert.equal(w.shown.length,1);if(status!==429){assert.equal(closed,1);assert.equal(w.posted.length,0);assert.equal(w.shown[0].title,'Okta-Desk');}else assert.equal(w.posted.length,1);
});
test('read result clears old cards and never retries or shows detailed text',async()=>{
  let closed=0;const w=worker({tray:[{data:{kind:'okta-chat',room:'test',seq:2},close(){closed++;}}],reply:()=>Response.json({keep:[],notices:[]})});
  await w.push();assert.equal(closed,1);assert.equal(w.requests.length,2);assert.deepEqual(w.requests.map(r=>r.body.events.map(e=>e.seq)),[[1],[2]]);assert.equal(w.posted.length,0);assert.equal(w.shown[0].title,'Okta-Desk');
});
for(const [name,result] of [['null',null],['invalid keep',{keep:[2],notices:fresh.notices}],['no current keep',{keep:[1],notices:fresh.notices}],['duplicate notice',{keep:[0],notices:[...fresh.notices,...fresh.notices]}],['wrong type',{keep:[0],notices:[{index:0,title:{},body:'bad'}]}],['null notice',{keep:[0],notices:[null]}],['blank body',{keep:[0],notices:[{index:0,title:'title',body:'  '}]}]])test(`malformed ${name} cannot reveal text`,async()=>{
  const w=worker({reply:()=>Response.json(result)});await w.push();assert.equal(w.requests.length,1);assert.equal(w.shown.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);
});
test('malformed JSON is not retried',async()=>{const w=worker({reply:()=>new Response('{')});await w.push();assert.equal(w.requests.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);});
test('second failure ends retry and preserves generic fallback',async()=>{const w=worker({reply:()=>{throw Error('offline');}});await w.push();assert.equal(w.requests.length,2);assert.equal(w.shown.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);});
for(const phase of ['fetch','json'])test(`bounded ${phase} timeout reserves the final 75ms of 4500ms for windows without AbortController`,async()=>{
  const w=worker({timers:true,reply:()=>phase==='fetch'?new Promise(()=>{}):{ok:true,status:200,json:()=>new Promise(()=>{})}});
  await w.push();assert.equal(w.requests.length,1);assert.deepEqual(w.budgets.filter(ms=>ms!==300&&ms!==100),[4425,75,4500]);assert.equal(w.posted.length,1);assert.equal(w.posted[0].systemSound,true);assert.equal(w.shown.length,1);assert.notEqual(w.shown[0].body,fresh.notices[0].body);
});
test('fast success clears deadline and does not wait or retry with AbortController',async()=>{const w=worker({timers:true,abort:true});await w.push();privateShown(w);assert.equal(w.requests.length,1);assert.equal(w.requests[0].options.signal.aborted,false);assert.deepEqual(w.budgets.filter(ms=>ms!==300&&ms!==100),[4425,4500]);});
test('broken old records are omitted while valid old records are cleaned',async()=>{
  let closed=0;const tray=[null,{data:{event:{kind:'message',seq:2}}},{get data(){throw Error('broken');}},{data:{kind:'okta-chat',seq:2,room:'test'},close(){closed++;}}];
  const w=worker({tray});await w.push();privateShown(w);assert.deepEqual(w.requests.map(r=>r.body.events.map(e=>e.seq)),[[1],[2]]);assert.equal(w.requests[1].body.preview,false);assert.equal(closed,1);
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
  const env={DB,OKTA_PUSH_PRIVATE_KEY:'synthetic-preview154-fixture'};
  await DB.prepare('INSERT INTO mention_push_devices(endpoint,p256dh,auth,member_id) VALUES(?,?,?,?)').bind(device.endpoint,device.p256dh,device.auth,'reader').run();
  const reply=async(_n,request)=>handleApi(new Request('https://desk.test/api/activity/notices',{method:'POST',headers:{'oai-authenticated-user-id':'reader','oai-authenticated-user-email':'reader@fixture.test','Content-Type':'application/json'},body:JSON.stringify(request.body)}),env);
  // Match the server's existing per-account preview setting, without enabling a device.
  const generic=worker({reply});await generic.push();assert.notEqual(generic.shown[0].body,'Synthetic fresh body');
  await DB.prepare("INSERT INTO settings(id) VALUES('push-preview/'||hex('reader'))").run();
  const detailed=worker({reply,permission:{get permission(){throw Error('unavailable');}}});await detailed.push();assert.equal(detailed.shown[0].body,'Synthetic fresh body');
  const badges=[],hidden=worker({reply,badges});
  await hidden.push();assert.deepEqual(badges,[1]);assert.equal(hidden.requests[0].body.badge,true);
  await hidden.push({...event,previewBinding:'invalid'});assert.deepEqual(badges,[1]);
  await DB.prepare("UPDATE message_mentions SET read_at=1 WHERE message_seq=1").run();
  await hidden.push();assert.deepEqual(badges,[1,0]);
  const read=worker({reply});await read.push();assert.equal(read.shown[0].title,'Okta-Desk');assert.equal(read.posted.length,0);assert.equal(read.requests.length,1);
});

test('immediate connection failure lets the network recover before one retry',async()=>{
  const w=worker({timers:true,reply:()=>{if(w.now()<800)throw Error('offline until 800ms');return Response.json(fresh);}});
  await w.push();privateShown(w);assert.deepEqual(w.budgets.filter(ms=>ms!==300&&ms!==100),[4425,950,3475,4500]);assert.equal(w.requests.length,2);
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
  const w=worker({tray,reply:(n,r)=>n===1?new Response(null,{status:503}):legacy&&n===2?new Response(null,{status:404}):Response.json({keep:r.body.preview===false?r.body.events.map((_,i)=>i):r.body.notifications?.length>1?r.body.notifications.map((_,i)=>i):[],...(legacy?{}:{notices:[]})})});
  await w.push({...event,seq:5,path:'/#topics/test?message=5'});
  assert.equal(w.requests.length,legacy?4:3);assert.equal(w.requests[0].body.events.length,1);assert.equal(w.requests[1].body.events.length,1);
  if(legacy)assert.deepEqual(w.requests[2].body.notifications,[{seq:5,room:'test'}]);
  assert.equal(duplicate.closes,1);assert.equal(beyond.closes,1);assert.equal(other.closes,0);assert.equal(wrongRoom.closes,0);
  assert.ok(tray.slice(3,-1).every(card=>card.closes===0));assert.equal(w.posted.length,0);assert.equal(w.shown.length,1);assert.equal(w.shown[0].title,'Okta-Desk');
});
test('direct successful reconciliation closes a rejected duplicate exactly once',async()=>{
  const duplicate=countedCard(5),other=countedCard(6);
  const w=worker({tray:[duplicate,other],reply:(_n,r)=>Response.json({keep:r.body.preview===false?[0]:[],notices:[]})});
  await w.push({...event,seq:5,path:'/#topics/test?message=5'});
  assert.equal(w.requests.length,2);assert.equal(duplicate.closes,1);assert.equal(other.closes,0);assert.equal(w.posted.length,0);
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
  const w=worker({tray,reply:(n,r)=>{
    if(legacy&&n===1)return new Response(null,{status:404});
    const entries=r.body.events||r.body.notifications;return Response.json({keep:entries.length===1?[]:entries.map((_,i)=>i),...(legacy?{}:{notices:[]})});
  }});
  await w.push();
  assert.equal(w.requests.length,legacy?3:2);assert.equal(w.requests[0].body.events.length,1);
  if(legacy)assert.equal(w.requests[1].body.notifications.length,1);
  assert.equal(inside.closes,1);assert.equal(beyond.closes,1);assert.equal(wrongRoom.closes,0);assert.ok(unrelated.every(card=>card.closes===0));
  assert.equal(w.posted.length,0);assert.equal(w.shown.length,1);assert.equal(w.shown[0].title,'Okta-Desk');
});

for(const mode of ['late-network','late-http-error'])test('preview retry adds no recovery delay after '+mode,async()=>{
 const w=worker({timers:true,reply:n=>{if(n===1){if(mode==='late-network'){w.elapse(1000);throw Error('late disconnect');}w.elapse(1000);return new Response(null,{status:503});}return Response.json(fresh);}});
 await w.push();privateShown(w);assert.equal(w.requests.length,2);assert(!w.budgets.includes(950));assert.deepEqual(w.budgets.filter(ms=>ms!==300&&ms!==100),[4425,3425,4500]);
});

test('400ms transport failure leaves one recovery window until 950ms',async()=>{
 const w=worker({timers:true,reply:n=>{if(n===1){w.elapse(400);throw Error('connection lost');}if(w.now()<800)throw Error('still offline');return Response.json(fresh);}});
 await w.push();privateShown(w);assert.equal(w.requests.length,2);assert.deepEqual(w.budgets.filter(ms=>ms!==300&&ms!==100),[4425,550,3475,4500]);
});

for(const status of [408,500,502,503,504])for(const elapsed of [0,400,1100])test(`HTTP ${status} at ${elapsed}ms shares the 950ms recovery window`,async()=>{
 const w=worker({timers:true,reply:n=>{if(n===1){w.elapse(elapsed);return new Response(null,{status});}if(w.now()<780)return new Response(null,{status});return Response.json(fresh);}});
 await w.push();privateShown(w);assert.equal(w.requests.length,2);
 assert.deepEqual(w.budgets.filter(ms=>ms!==300&&ms!==100),elapsed<950?[4425,950-elapsed,3475,4500]:[4425,4425-elapsed,4500]);
});

test('background badge drops late checks after a newer push or account reset and defers to visible windows',async()=>{
 const badges=[],pending=Promise.withResolvers(),reply=n=>n===1?pending.promise:Response.json({...fresh,badge:7});
 const w=worker({reply,badges});
 const first=w.push();while(!w.requests.length)await new Promise(r=>setImmediate(r));
 await w.push({...event,seq:2,path:'/#topics/test?message=2'});assert.deepEqual(badges,[7]);
 pending.resolve(Response.json({...fresh,badge:2}));await first;assert.deepEqual(badges,[7]);
 const leaving=worker({reply:()=>Response.json({...fresh,badge:8}),badges}),late=leaving.push();
 leaving.reset();await late;assert.deepEqual(badges,[7]);
 const active=worker({reply:()=>Response.json({...fresh,badge:9}),badges,visible:true});
 await active.push();assert.deepEqual(badges,[7]);
});
