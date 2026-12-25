import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),message={kind:'message',seq:7,path:'/#topics/test?region=kmv&message=7'};
async function probe({phase='fetch',from=false,to=false,abort=true,windowDelay=50,windowHang=false,success=false,showFailure=false}={}){
 let now=0,ticket=0,visible=from,finished=false,error,waits=0;const timers=new Map(),requests=[],enumerations=[],shown=[],posted=[];
 const later=(fn,ms)=>{const id=++ticket;timers.set(id,{fn,at:now+ms});return id;},wait=ms=>new Promise(resolve=>later(resolve,ms));
 const self={registration:{getNotifications:async()=>[],pushManager:{getSubscription:()=>new Promise(()=>{})},showNotification:async(title,props)=>{if(showFailure)throw Error('OS rejected');shown.push({at:now,title,...props});}},clients:{matchAll:async()=>{enumerations.push(now);if(windowHang)return new Promise(()=>{});await wait(windowDelay);return [{visibilityState:visible?'visible':'hidden',postMessage:event=>posted.push({at:now,event,shown:shown.length})}];}},addEventListener:(kind,fn)=>{if(kind==='push')self.push=fn;}};
 const context={self,URL,crypto:globalThis.crypto,Notification:{permission:'granted'},setTimeout:later,clearTimeout:id=>timers.delete(id),Date:class extends Date{static now(){return now;}},fetch:async(url,options)=>{
  const request={at:now,url,body:JSON.parse(options.body),signal:options.signal};requests.push(request);
  if(phase==='fetch'){if(success)await wait(4200);else await new Promise(resolve=>later(resolve,6300));}
  return {ok:true,status:200,headers:new Headers(),json:async()=>{if(phase==='json'){if(success)await wait(4200);else await new Promise(resolve=>later(resolve,6300));}return {keep:[0],notices:[{index:0,title:'Authorized now',body:'CURRENT_ONLY',previewVerified:true}]};}};
 }};
 if(abort)context.AbortController=AbortController;
 runInNewContext(source,context);later(()=>{visible=to;},1000);self.push({data:{json:()=>message},waitUntil:p=>{waits++;p.then(()=>{finished=true;},failure=>{error=failure;finished=true;});}});
 async function tick(force=false){await new Promise(resolve=>setImmediate(resolve));if(finished&&!force)return;const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];if(next){timers.delete(next[0]);now=next[1].at;next[1].fn();}}
 for(let i=0;i<100&&!finished;i++)await tick();assert.equal(finished,true);assert.equal(waits,1);
 return {requests,enumerations,shown,posted,error,ms:now,drain:async()=>{for(let i=0;i<20&&timers.size;i++)await tick(true);await new Promise(resolve=>setImmediate(resolve));}};
}
for(const phase of ['fetch','json'])for(const [from,to] of [[false,true],[true,false]])for(const abort of [false,true])test(`stalled ${phase} ${from?'visible':'hidden'}→${to?'visible':'hidden'} uses a fresh window after timeout, AbortController=${abort}`,async()=>{
 const r=await probe({phase,from,to,abort});assert.equal(r.error,undefined);assert.equal(r.requests.length,1);assert.deepEqual(r.enumerations,[4425]);assert.ok(r.ms<=4500);assert.equal(r.shown.length,1);assert.notEqual(r.shown[0].body,'CURRENT_ONLY');assert.equal(r.shown[0].silent,to);assert.equal(r.posted.length,1);assert.equal(r.posted[0].event.seq,7);
 if(to)assert.equal(r.posted[0].event.systemSound,undefined);else{assert.equal(r.posted[0].event.systemSound,true);assert.equal(r.posted[0].shown,1);}
 if(abort)assert.equal(r.requests[0].signal.aborted,true);await r.drain();assert.equal(r.shown.length,1);assert.equal(r.posted.length,1);assert.equal(r.requests.length,1);
});
for(const phase of ['fetch','json'])for(const to of [false,true])test(`4200ms ${phase} plus 100ms subscription lookup keeps preview and final visibility=${to}`,async()=>{
 const r=await probe({phase,from:!to,to,success:true});assert.equal(r.error,undefined);assert.equal(r.requests.length,1);assert.equal(r.requests[0].body.bindingMode,'delivery');assert.equal(r.requests[0].signal.aborted,false);assert.deepEqual(r.enumerations,[4300]);assert.equal(r.shown[0].body,'CURRENT_ONLY');assert.equal(r.shown[0].silent,to);assert.ok(r.ms<=4500);assert.equal(r.posted.length,1);assert.equal(r.posted[0].event.systemSound,to?undefined:true);
});
test('a hanging final window enumeration remains bounded by 4500ms',async()=>{const r=await probe({windowHang:true});assert.deepEqual(r.enumerations,[4425]);assert.ok(r.ms<=4500);assert.equal(r.shown.length,1);assert.equal(r.shown[0].silent,false);assert.equal(r.posted.length,0);});
test('hidden timeout never reports systemSound when showNotification fails',async()=>{const r=await probe({from:true,to:false,showFailure:true});assert.match(r.error.message,/OS rejected/);assert.deepEqual(r.enumerations,[4425]);assert.equal(r.shown.length,0);assert.equal(r.posted.length,0);});
