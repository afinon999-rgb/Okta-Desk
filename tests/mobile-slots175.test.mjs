import test from 'node:test';
import assert from 'node:assert/strict';
import {apiWithTimeout,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {readChatPage} from '../src/client/chat-request.js';

const settle=async()=>{for(let i=0;i<80;i++)await Promise.resolve()};
const tick=async(t,n=0)=>{t.mock.timers.tick(n);await settle()};
function setup(t,fetch){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  globalThis.window=Object.assign(new EventTarget(),{location:{hash:'#topics/test'}});
  globalThis.document=Object.assign(new EventTarget(),{hidden:false});
  setClientWorkspace('fest','reader');
  const log=[];
  t.mock.method(globalThis,'fetch',(url,options)=>{
    const route=url.split('?')[0].slice(5);
    assert(!options.method);
    assert.equal(options.priority,route==='activity'?'low':'high');
    log.push([Date.now(),route]);
    return fetch(route,options.signal);
  });
  t.after(()=>{setClientWorkspace('');delete globalThis.window;delete globalThis.document;assert(!webRequestPending());});
  return log;
}
const passive=(signal,passive=true)=>apiWithTimeout('activity?chat=all',undefined,12000,{signal,retry:false,passive,canReplace:()=>false});
const chat=()=>readChatPage('thread?id=test',null,undefined,undefined,true,undefined,()=>false);
const state=()=>apiWithTimeout('state?chat=1',undefined,12000,{retry:false});
test('a passive activity poll cannot take the last slot needed to reopen the visible thread',async t=>{
  // A constrained transport with two free streams, 8 s to first byte.
  const queue=[];
  let active=0;
  const log=setup(t,(route,signal)=>new Promise(resolve=>{
    function start(){
      if(signal.aborted)return;
      active++;
      setTimeout(()=>{
        active--;resolve(Response.json({route}));
        queue.shift()?.();
      },8000);
    }
    if(active<2)start();else queue.push(start);
  }));
  const outcome=Promise.allSettled([passive().result,state().result,chat()]);
  await settle();
  for(const ms of [0,5000,3000,4000,4000])await tick(t,ms);
  const completed=(await outcome).map(x=>x.reason?.code||x.value?.route||x.value?.value.route);
  assert.deepEqual(completed,['activity','state','thread'],JSON.stringify({log,completed}));
  assert.deepEqual(log,[[0,'state'],[0,'thread'],[5000,'activity']]);
});
for(const event of ['headers','abort','session','hide','manual','late'])test('activity scheduling obeys '+event,async t=>{
  let reply;
  const log=setup(t,route=>route==='state'?new Promise(resolve=>{reply=resolve}):
    event==='late'?new Promise(()=>{}):Response.json({ok:true}));
  const activity=passive(undefined,event!=='manual'),workspace=state();
  const outcome=Promise.allSettled([workspace.result,activity.result]);
  await settle();await tick(t);await tick(t,350);
  if(event==='abort')activity.abort();
  if(event==='session')setClientWorkspace('brew','other');
  if(event==='hide')document.hidden=true;
  if(event==='late'){
    await tick(t,4650);await tick(t,7000);
    assert(webRequestPending());
    await tick(t,5000);
    assert.deepEqual(log,[[0,'state'],[5000,'activity']]);
    assert.deepEqual((await outcome).map(r=>r.reason.code),['request_timeout','request_timeout']);
    return;
  }
  reply(Response.json({ok:true}));
  await settle();await tick(t,6000);
  const result=(await outcome)[1];
  if(['session','abort','hide'].includes(event)){
    assert.equal(result.reason.cancelled,true);
    assert.deepEqual(log,[[0,'state']]);
  }else{
    assert.equal(result.value.ok,true);
    assert.deepEqual(log,event==='manual'?[[0,'activity'],[0,'state']]:[[0,'state'],[350,'activity']]);
  }
});
test('after a shared reset the existing state retry can restore the activity feed too',async t=>{
  const log=setup(t,async route=>{
    if(Date.now()<600)throw Error('reset');
    return Response.json({route});
  });
  const result=Promise.allSettled([passive().result,apiWithTimeout('state?chat=1',undefined,12000,{}).result]);
  await settle();await tick(t);await tick(t,750);
  const completed=(await result).map(r=>r.value?.route||r.reason?.message);
  assert.deepEqual(completed,['activity','state'],JSON.stringify({log,completed}));
  assert.deepEqual(log,[[0,'state'],[750,'state'],[750,'activity']]);
});
