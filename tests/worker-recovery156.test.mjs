import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';
import {activityNotice} from '../src/client/activity-notice.js';
const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
const chat={kind:'message',seq:7,path:'/#topics/test?region=kmv&message=7'};
function worker({hang='',visible=false,lock=false,tray=[],reply,showFailure=false,openFailure=false}={}){
  const handlers={},shown=[],posted=[],requests=[],opened=[];
  let hidden=!visible;
  const self={location:{origin:'https://desk.test'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{getNotifications:async()=>hang==='tray'?new Promise(()=>{}):tray,showNotification:async(title,options)=>{if(showFailure)throw Error('OS rejected');shown.push({title,...options});}},
    clients:{matchAll:async()=>hang==='windows'?new Promise(()=>{}):[{url:'https://desk.test/',visibilityState:hidden?'hidden':'visible',postMessage:event=>posted.push(event)}],
      openWindow:async url=>{opened.push(url);if(openFailure)throw Error('blocked');return {};}}};
  runInNewContext(source,{self,URL,crypto:webcrypto,Date,Notification:{permission:'granted'},AbortController,
    clearTimeout,setTimeout:(fn,delay)=>setTimeout(fn,delay/100),fetch:async(url,options)=>{
      requests.push(JSON.parse(options.body));if(lock)hidden=true;
      return reply?reply(requests.length):Response.json({keep:[0],notices:[]});
    }});
  function trigger(kind,data){let result;handlers[kind]({...data,waitUntil:p=>result=p});return result;}
  return {shown,posted,requests,opened,push:(message=chat)=>trigger('push',{data:{json:()=>message}}),
    click:(path,close)=>trigger('notificationclick',{notification:{data:{path},close}})};
}
for(const hang of ['tray','windows'])test('worker bounds hanging '+hang+' and keeps authenticated validation',async()=>{
  const w=worker({hang});await w.push();assert.equal(w.requests.length,1);assert.equal(w.shown.length,1);assert.equal(w.shown[0].silent,false);
});
test('visibility after server validation determines system sound; only successful show marks sound',async()=>{
  const w=worker({visible:true,lock:true});await w.push();assert.equal(w.shown[0].silent,false);assert.equal(w.posted[0].systemSound,true);
  const failed=worker({showFailure:true});await assert.rejects(failed.push());assert.equal(failed.posted.length,0);
});
test('same pending chat is claimed once while independent chats can validate and ring',async()=>{
  const w=worker();await Promise.all([w.push(),w.push(),w.push({...chat,seq:8,path:'/#topics/other?message=8'})]);
  assert.equal(w.shown.length,2);assert.equal(w.posted.length,2);assert.equal(w.requests.length,2);
});
test('settled chat claim permits fresh read denial and closes old preview',async()=>{
  let closed=0;const tray=[{data:{kind:'okta-chat',room:'test',seq:7},close(){closed++;}}];
  const w=worker({tray,reply:n=>Response.json({keep:n===1?[0,1]:[],notices:[]})});await w.push();await w.push();
  assert.equal(w.requests.length,4);assert.deepEqual(w.requests.map(r=>r.events.length),[1,2,1,2]);assert.equal(closed,1);assert.equal(w.posted.length,0);
});
for(const kind of ['task-comment','task-assigned','support','application'])test('visible '+kind+' keeps system sound',async()=>{
  const path=kind.startsWith('task-')?'/#tasks/example?day=2030-01-02':kind==='support'?'/#support':'/#settings/team/applications';
  const w=worker({visible:true});await w.push({kind,path});assert.equal(w.shown[0].silent,false);
});
test('rescheduled note retains current deadline for validation and can ring again',async()=>{
  const id='12345678-1234-1234-1234-123456789012';
  const w=worker({tray:[{data:{event:{kind:'personal-note',id,path:'/#notebook',dueAt:1000}},close(){}}]});
  await w.push({kind:'personal-note',id,path:'/#notebook',dueAt:2000});
  assert.equal(w.requests[0].events[0].dueAt,2000);assert.equal(w.shown[0].silent,false);assert.equal(w.posted.length,1);
});
test('failed window opening retains a clickable card and malformed or foreign links do not open',async()=>{
  let closed=0;const w=worker({hang:'windows',openFailure:true});await w.click('/#tasks',()=>closed++);assert.equal(closed,0);assert.equal(w.opened.length,1);
  for(const path of ['https://[','https://foreign.test/','/unexpected'])await w.click(path,()=>closed++);
  assert.equal(closed,0);assert.equal(w.opened.length,1);
});
test('fresh mention below highest is drawn only from authorized unread feed, once, and without history replay',()=>{
  const now=1000000,events={now,seen:new Map(),suppressed:new Map()},row={seq:7,kind:'mention',created_at:now-60000,notice_at:now};
  const feed={latest:{seq:8},items:[row]};
  assert.equal(activityNotice(feed,8,false,now-10000,events).item,row);
  assert.equal(activityNotice(feed,8,false,now-10000,events).item,null);
  assert.equal(activityNotice({latest:{seq:8},items:[]},8,false,now-10000,{...events,seen:new Map()}).item,null);
  assert.equal(activityNotice({...feed,items:[{...row,notice_at:now-120001}]},8,false,0,{...events,seen:new Map()}).item,null);
  assert.equal(activityNotice(feed,8,false,now-10000,{...events,seen:new Map(),suppressed:new Map([[7,now]])}).item,null);
  assert.equal(activityNotice(feed,8,false,now-10000,{...events,seen:new Map()}).item,row,'new account owns its own seen map');
});
function renewal({status='offline',replace=false,revoke=false,hang=false}={}){
  const handlers={},requests=[];let permission='granted';
  const sub=endpoint=>({options:{applicationServerKey:new Uint8Array([0])},toJSON:()=>({endpoint,keys:{auth:'synthetic',p256dh:'synthetic'}})});
  const old=sub('previous'),fresh=sub('fresh');let current=fresh;
  const self={location:{origin:'https://desk.test'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{pushManager:{getSubscription:async()=>current}}};
  runInNewContext(source,{self,URL,Date,Notification:{get permission(){return permission;}},AbortController,
    clearTimeout,setTimeout:(fn,delay)=>setTimeout(fn,delay/100),fetch:async(url,options)=>{
      requests.push(JSON.parse(options.body));
      if(requests.length>1)return Response.json({enabled:true});
      if(replace)current=sub('another-account');if(revoke)permission='denied';
      if(hang)return new Promise(()=>{});
      if(status==='offline')throw Error('offline');
      return new Response(null,{status,headers:{'Retry-After':status===429?'120':'0'}});
    }});
  return {requests,run:()=>{let result;handlers.pushsubscriptionchange({oldSubscription:old,newSubscription:fresh,waitUntil:p=>result=p});return result;}};
}
for(const status of ['offline',500,503])test('subscription renewal recovers a brief '+status+' with the same pair',async()=>{
  const r=renewal({status});await r.run();assert.equal(r.requests.length,2);assert.deepEqual(r.requests[1],r.requests[0]);
});
test('subscription renewal timeout is bounded and retains one limited retry',async()=>{
  const r=renewal({hang:true});await r.run();assert.equal(r.requests.length,2);
});
for(const status of [401,403,409,410,429])test('renewal stops at terminal HTTP or provider deadline '+status,async()=>{
  const r=renewal({status});await r.run();assert.equal(r.requests.length,1);
});
for(const condition of ['replace','revoke'])test('renewal stops after '+condition,async()=>{
  const r=renewal({[condition]:true});await r.run();assert.equal(r.requests.length,1);
});
