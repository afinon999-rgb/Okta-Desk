import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';
const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
async function push({status=200,body,tray,kind='message'}={}){
  const handlers={},shown=[],calls=[];
  const registration={showNotification:async(title,options)=>shown.push({title,...options}),...(tray&&{getNotifications:async()=>tray})};
  const self={location:{origin:'https://desk.test'},registration,clients:{matchAll:async()=>[]},addEventListener:(name,fn)=>handlers[name]=fn};
  runInNewContext(source,{self,URL,AbortSignal,crypto:webcrypto,fetch:async(url)=>{calls.push(url);return Response.json(body||{keep:tray?[0,1]:[0],notices:[]},{status});}});
  let pending;
  handlers.push({data:{json:()=>({kind,seq:1,path:kind==='support'?'/#support':'/#topics/test?message=1',preview:{sender:'PRIVATE',text:'SECRET'}})},waitUntil:p=>pending=p});
  await pending;return {shown,calls};
}
test('SW verifies incoming push without Safari getNotifications and hides uncertain previews',async()=>{
  const result=await push();assert.equal(result.calls.length,1);assert.ok(result.calls.includes('/api/activity/notices'));
  assert.notEqual(result.shown[0].title,'PRIVATE');assert.notEqual(result.shown[0].body,'SECRET');
  const failed=await push({status:503});assert.notEqual(failed.shown[0].body,'SECRET');
});
test('expired sessions acknowledge without private cards and never replace the current notification tag',async()=>{
  const result=await push({status:401});
  assert.equal(result.shown.length,1);assert.equal(result.shown[0].silent,true);assert.match(result.shown[0].tag,/dismiss-/);assert.notEqual(result.shown[0].tag,'okta-chat-1');
});
test('duplicate receipt keeps existing card and produces no second audible notification',async()=>{
  const result=await push({tray:[{tag:'okta-chat-1',data:{kind:'okta-chat',seq:1,room:'test'}}]});assert.equal(result.shown.length,1);assert.equal(result.shown[0].silent,true);assert.equal(result.shown[0].tag,'okta-chat-1');
});

function worker({tray=[],getError=false,oldServer=false}={}){
  const handlers={},shown=[],requests=[],posted=[],timers=[];
  let status=200;
  const registration={getNotifications:async()=>{if(getError)throw Error('unavailable');return tray;},showNotification:async(title,options)=>shown.push({title,...options})};
  const self={registration,clients:{matchAll:async()=>[{visibilityState:'visible',postMessage:e=>posted.push(e)}]},addEventListener:(name,fn)=>handlers[name]=fn};
  const fetch=async(url,options)=>{
    const data=JSON.parse(options.body);requests.push({url,data});
    if(oldServer&&url==='/api/activity/notices')return new Response(null,{status:404});
    const entries=data.events||data.notifications;
    return Response.json({keep:entries.map((_,index)=>index),...(data.events&&{notices:[]})},{status});
  };
  runInNewContext(source,{self,URL,AbortSignal,crypto:webcrypto,fetch,setTimeout:fn=>{timers.push(175);fn();}});
  return {shown,requests,posted,timers,setStatus:value=>status=value,push:async message=>{let job;handlers.push({data:{json:()=>message},waitUntil:p=>job=p});await job;}};
}
const chatEvent=seq=>({kind:'message',seq,path:'/#topics/test?message='+seq});
test('current event is checked alone before one bounded old-only batch, including failed enumeration',async()=>{
  const tray=Array.from({length:205},(_,i)=>({data:{kind:'okta-chat',seq:i+1,room:'test'}}));
  const w=worker({tray});await w.push(chatEvent(999));
  assert.equal(w.requests.length,2);assert.deepEqual(w.requests[0].data.events.map(e=>e.seq),[999]);assert.equal(w.requests[1].data.events.length,100);assert.equal(w.requests[1].data.preview,false);assert(!w.requests[1].data.events.some(e=>e.seq===999));
  const failed=worker({getError:true});await failed.push(chatEvent(998));assert.equal(failed.requests.length,1);assert.equal(failed.requests[0].data.events[0].seq,998);assert.equal(failed.shown.length,1);
});
test('support deliveries queued before retirement never notify the page or reveal the category',async()=>{
  const tray=[{tag:'okta-support',data:{kind:'okta-support',path:'/#support'}}];
  const w=worker({tray});await w.push({kind:'support',path:'/#support'});await w.push({kind:'support',path:'/#support'});
  assert.equal(w.posted.length,0);assert.equal(w.shown.length,2);assert.ok(w.shown.every(n=>n.silent&&n.tag.startsWith('okta-dismiss-')));
});
test('new worker uses old server chat contract without trusting old preview',async()=>{
  const w=worker({oldServer:true});await w.push({...chatEvent(1),preview:{sender:'PRIVATE',text:'SECRET'}});
  assert.deepEqual(w.requests.map(r=>r.url),['/api/activity/notices','/api/activity/notifications']);
  assert.deepEqual(w.requests[1].data.notifications,[{seq:1,room:'test'}]);assert.doesNotMatch(JSON.stringify(w.shown),/SECRET|PRIVATE/);
});
test('expired access closes old cards before the silent acknowledgement and waits for the OS tray',async()=>{
  const closed=[];const w=worker({tray:[{tag:'okta-chat-1',data:{kind:'okta-chat',seq:1,room:'test'},close(){closed.push(1);}}]});
  w.setStatus(401);await w.push(chatEvent(1));assert.ok(closed.length>0);assert.equal(w.posted.length,0);assert.equal(w.shown.length,1);assert.equal(w.shown[0].silent,true);assert.deepEqual(w.timers,[175]);
});
