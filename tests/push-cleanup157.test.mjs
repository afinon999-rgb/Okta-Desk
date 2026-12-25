import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import{runInNewContext}from'node:vm';
const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),message={kind:'message',seq:5,path:'/#topics/test?region=kmv&message=5'};
const ok=(keep=[0])=>Response.json({keep,notices:[]});
function card(seq,room='test'){return {tag:'okta-chat-'+seq,data:{kind:'okta-chat',room,seq},closes:0,close(){this.closes++;}};}
async function probe(reply,{cards=[card(5),card(6)],abort=false}={}){
 let now=0,ticket=0,finished=false;const timers=new Map(),requests=[],shown=[],handlers={};
 const wait=(fn,ms)=>{const id=++ticket;timers.set(id,{fn,at:now+ms});return id;};
 const self={registration:{getNotifications:async()=>cards.filter(c=>!c.closes),showNotification:async(title,props)=>shown.push({at:now,title,...props})},clients:{matchAll:async()=>[]},addEventListener:(k,fn)=>handlers[k]=fn};
 const context={self,URL,crypto:globalThis.crypto,Date:class extends Date{static now(){return now;}},setTimeout:wait,clearTimeout:id=>timers.delete(id),fetch:async(url,options)=>{const request={at:now,url,body:JSON.parse(options.body),shown:shown.length,signal:options.signal};requests.push(request);return reply(request,requests.length,ms=>new Promise(resolve=>wait(resolve,ms)));}};
 if(abort)context.AbortController=AbortController;
 runInNewContext(source,context);handlers.push({data:{json:()=>message},waitUntil:p=>p.then(()=>{finished=true;})});
 for(let i=0;i<100&&!finished;i++){await new Promise(resolve=>setImmediate(resolve));if(finished)break;const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];if(next){timers.delete(next[0]);now=next[1].at;next[1].fn();}}
 assert.equal(finished,true);return {requests,shown,cards,ms:now,drain:async()=>{for(let i=0;i<20;i++){await new Promise(resolve=>setImmediate(resolve));const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;timers.delete(next[0]);now=next[1].at;next[1].fn();}}};
}
for(const status of [401,403])test('terminal '+status+' closes old private cards once and performs no cleanup request',async()=>{const r=await probe(()=>new Response(null,{status}));assert.equal(r.requests.length,1);assert.deepEqual(r.cards.map(c=>c.closes),[1,1]);assert.equal(r.shown.length,1);assert.equal(r.shown[0].silent,true);});
for(const retry of [null,'120'])test('429 delay '+retry+' cannot be bypassed by cleanup',async()=>{const r=await probe(()=>new Response(null,{status:429,headers:retry?{'Retry-After':retry}:{}}));assert.equal(r.requests.length,1);assert.deepEqual(r.cards.map(c=>c.closes),[0,0]);assert.equal(r.shown.length,1);});
for(const failure of ['network','503','malformed'])test('uncertain '+failure+' never starts cleanup or closes old cards',async()=>{const r=await probe(()=>{if(failure==='network')throw Error('offline');return failure==='503'?new Response(null,{status:503}):ok([1]);});assert.equal(r.requests.length,failure==='malformed'?1:2);assert.deepEqual(r.cards.map(c=>c.closes),[0,0]);assert.equal(r.shown.length,1);});
for(const cleanup of ['503','429','network','malformed','401','403'])test('old-only cleanup '+cleanup+' has exactly one attempt without rechecking current',async()=>{
 const r=await probe((req,n)=>{if(n===1)return ok();if(cleanup==='network')throw Error('offline');if(cleanup==='malformed')return ok([1]);return new Response(null,{status:Number(cleanup),headers:{'Retry-After':'120'}});});
 assert.equal(r.requests.length,2);assert.deepEqual(r.requests[0].body.events.map(e=>e.seq),[5]);assert.deepEqual(r.requests[1].body.events.map(e=>e.seq),[6]);assert.equal(r.requests[1].body.preview,false);assert.equal(r.requests[1].body.subscriptionProof,undefined);assert.equal(r.requests[1].shown,1);assert.equal(r.shown.length,1);assert.deepEqual(r.cards.map(c=>c.closes),['401','403'].includes(cleanup)?[1,1]:[0,0]);
});
test('short Retry-After precedes one current retry and then a distinct old-only cleanup',async()=>{const r=await probe((_req,n)=>n===1?new Response(null,{status:429,headers:{'Retry-After':'1'}}):ok());assert.equal(r.requests.length,3);assert.ok(r.requests[1].at>=1000);assert.deepEqual(r.requests.map(req=>req.body.events.map(e=>e.seq)),[[5],[5],[6]]);assert.equal(r.requests[2].shown,1);});
for(const legacy of [false,true])test('confirmed read closes all matching cards beyond batch, preserves other rooms and sweeps old records once, legacy='+legacy,async()=>{
 const duplicate=card(5),beyond=card(5),wrongRoom=card(5,'other'),others=Array.from({length:105},(_,i)=>card(i+10)),cards=[duplicate,...others,beyond,wrongRoom];
 const r=await probe((req,n)=>{if(legacy&&n===1)return new Response(null,{status:404});const entries=req.body.events||req.body.notifications;return legacy?Response.json({keep:entries.length===1?[]:entries.map((_,i)=>i)}):ok(entries.length===1?[]:entries.map((_,i)=>i));},{cards});
 assert.equal(r.requests.length,legacy?3:2);assert.equal(duplicate.closes,1);assert.equal(beyond.closes,1);assert.equal(wrongRoom.closes,0);assert.ok(others.every(c=>c.closes===0));const last=r.requests.at(-1),entries=last.body.events||last.body.notifications;assert.equal(entries.length,100);assert.ok(entries.every(e=>e.seq!==5));assert.equal(last.url,legacy?'/api/activity/notifications':'/api/activity/notices');assert.equal(r.shown.length,1);
});
for(const abort of [false,true])test('one shared 4500ms deadline also bounds old JSON cleanup with AbortController='+abort,async()=>{
 const r=await probe(async(_req,n,wait)=>{if(n===1){await wait(4200);return ok();}return {ok:true,status:200,headers:new Headers(),json:async()=>{await wait(4000);return {keep:[],notices:[]};}};},{abort});assert.equal(r.requests.length,2);assert.equal(r.shown.length,1);assert.ok(r.shown[0].at<=4500);assert.ok(r.ms<=4500);assert.deepEqual(r.cards.map(c=>c.closes),[0,0]);await r.drain();assert.deepEqual(r.cards.map(c=>c.closes),[0,0]);assert.equal(r.shown.length,1);assert.equal(r.requests.length,2);
});

for(const notices of [[null],[{index:0,title:{},body:'bad'}],[{index:0,title:'title',body:'body'},{index:0,title:'title',body:'body'}]])test('ambiguous current notice envelope never authorizes an old-card sweep '+JSON.stringify(notices),async()=>{
 const r=await probe(()=>Response.json({keep:[0],notices}));assert.equal(r.requests.length,1);assert.deepEqual(r.cards.map(c=>c.closes),[0,0]);assert.equal(r.shown.length,1);
});
test('valid current read ignores irrelevant preview but cannot authorize cleanup from its contradictory envelope',async()=>{const r=await probe(()=>Response.json({keep:[],notices:[{index:0,title:'stale',body:'stale'}]}));assert.equal(r.requests.length,1);assert.deepEqual(r.cards.map(c=>c.closes),[1,0]);assert.equal(r.shown.length,1);assert.equal(r.shown[0].title,'Okta-Desk');});

for(const after of [new Date(1000).toUTCString(),'9'.repeat(500)])test('Retry-After HTTP date or unbounded delay stays within the common deadline '+after.slice(0,30),async()=>{
 const huge=after.startsWith('9'),r=await probe((_req,n)=>n===1?new Response(null,{status:503,headers:{'Retry-After':after}}):ok());assert.equal(r.requests.length,huge?1:3);if(!huge)assert.ok(r.requests[1].at>=1000);assert.ok(r.ms<=4500);
});
for(const abort of [false,true])test('late current response cannot sweep old cards or start another request, AbortController='+abort,async()=>{
 const r=await probe(async(_req,_n,wait)=>{await wait(6000);return ok();},{abort});assert.equal(r.requests.length,1);assert.equal(r.shown.length,1);assert.ok(r.ms<=4500);if(abort)assert.equal(r.requests[0].signal.aborted,true);await r.drain();assert.equal(r.requests.length,1);assert.equal(r.shown.length,1);assert.deepEqual(r.cards.map(c=>c.closes),[0,0]);
});
