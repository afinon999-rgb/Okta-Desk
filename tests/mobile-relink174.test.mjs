import {refreshRequests,pollWhileVisible} from '../src/client/refresh.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {api,apiWithTimeout,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {readChatPage} from '../src/client/chat-request.js';
const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve()};
const tick=async(t,n)=>{t.mock.timers.tick(n);await flush()};
const hold=()=>new Promise(()=>{});
function setup(t,request){
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});
  globalThis.window=Object.assign(new EventTarget(),{location:{hash:'#topics/test'}});
  globalThis.document=Object.assign(new EventTarget(),{hidden:false});
  setClientWorkspace('fest','reader');
  const calls=[];
  t.mock.method(globalThis,'fetch',(url,opts)=>{
    calls.push({url,at:Date.now(),...opts});
    return request(url,opts);
  });
  t.after(()=>{setClientWorkspace('');delete globalThis.window;delete globalThis.document;assert(!webRequestPending())});
  return calls;
}
const activity='activity?chat=all',thread='thread?id=test&around=31';
const eligible=()=>true;
const active=(r={canReplace:eligible},signal)=>apiWithTimeout(activity,undefined,12000,{retry:false,canReplace:r.canReplace,onResponse:r.response,signal}).result;
const around=(r={canReplace:eligible},signal)=>readChatPage(thread,null,signal,r.response,true,r.progress,r.canReplace).then(p=>p.value);
function mounted(t,every,load){
  const r=refreshRequests();let result;
  const stop=pollWhileVisible(every,()=>r.poll(()=>result=r.run((current,signal)=>load(r,signal),true)),r.invalidate);
  t.after(()=>{stop();r.invalidate()});
  return result;
}
const auth=()=>Response.json({viewer:{id:'reader',active_format:'fest'}});
test('one state recovery replaces both silent polls, no probe or parallel duplicate',async t=>{
  const count={};
  const calls=setup(t,async url=>{
    const route=url.split('?')[0];count[route]=(count[route]||0)+1;
    if(route==='/api/state'){if(count[route]===1)throw Error('reset');return auth();}
    if(count[route]===1)return hold();
    assert(calls.find(c=>c.url===url).signal.aborted);return Response.json({ok:true});
  });
  const result=Promise.all([mounted(t,6000,active),mounted(t,5000,around)]);await flush();await tick(t,5350);
  const state=apiWithTimeout('state',undefined,12000,{}).result;
  await flush();await tick(t,750);await state;
  assert.equal(calls.length,6);assert.deepEqual(await result,[{ok:true},{ok:true}]);
  assert.deepEqual(calls.map(c=>c.at),[0,0,5350,6100,6100,6100]);
  assert(calls.every(c=>!c.method));console.log('transport reset and healthy state',calls.map(c=>[c.at,c.url,c.signal.aborted]));
});
for(const mode of ['no tick','no reset','slow body','hidden','late','format','hash','wrong state','401','403','429','before','write','document','no auth','no newer GET'])test('no extra fetch with '+mode,async t=>{
  let count=0,resolve,peer;
  const calls=setup(t,async url=>{
    if(url==='/api/state'){
      if(++count===1)throw Error('reset');
      if(mode==='wrong state')return Response.json({viewer:{id:'someone'}});
      return auth();
    }
    if(url==='/api/entries')return new Promise(done=>{peer=done});
    if(['401','403','429','slow body'].includes(mode))return new Response(new ReadableStream(),{status:mode==='slow body'?200:+mode});
    return new Promise(done=>{resolve=done});
  });
  if(mode==='no auth')setClientWorkspace('');
  const pending=mode==='before'?readChatPage('thread?id=test&before=11'):mode==='document'?api('document-page',null,new AbortController().signal):mode==='write'?api('message',{x:1}):mode==='no tick'?around({canReplace:()=>false}):around();
  pending.catch(()=>{});
  await flush();await tick(t,5000);
  const old=mode==='no newer GET'?api('entries'):null;await flush();
  if(mode!=='no reset')await assert.rejects(api('state'));else count++;
  await tick(t,mode==='late'?5500:1100);
  if(mode==='hidden')document.hidden=true;
  if(mode==='format')setClientWorkspace('other','reader');
  if(mode==='hash')window.location.hash='#overview';
  const restore=old||api('state');if(old)peer(Response.json({}));await restore;await flush();
  assert.equal(calls.filter(c=>c.url!=='/api/state'&&c.url!=='/api/entries').length,1);
  if(mode==='hash')assert(!calls[0].signal.aborted);
  resolve?.(Response.json({ok:true}));await flush();await tick(t,12000);
  await pending.catch(()=>{});
});
test('replacement never extends 12 s or loops on repeated restores',async t=>{
  let count=0;
  const calls=setup(t,async url=>{
    if(url==='/api/state'){if(++count%2)throw Error('reset');return auth();}
    return hold();
  });
  const check=assert.rejects(around(),e=>e.code==='chat_timeout');await flush();await tick(t,5600);
  for(let i=0;i<6;i++){await assert.rejects(api('state'));await tick(t,200);await api('state');}
  assert.equal(calls.filter(c=>c.url!=='/api/state').length,2);
  await tick(t,5200);await check;assert.equal(Date.now(),12000);assert(calls.filter(c=>c.url!=='/api/state').every(c=>c.signal.aborted));
});
test('a late 304 is ignored after replacement, the authorized validator survives',async t=>{
  let count=0,release;
  const calls=setup(t,async url=>{
    if(url==='/api/state'){if(++count===1)throw Error('reset');return auth();}
    if(!release)return new Promise(done=>{release=done;});
    return Response.json({fresh:true});
  });
  const result=readChatPage(thread,{value:{old:true},etag:'"old"'},undefined,undefined,true,undefined,eligible);
  await flush();await tick(t,5000);await assert.rejects(api('state'));await tick(t,1000);await api('state');
  release(new Response(null,{status:304}));await flush();
  assert.deepEqual((await result).value,{fresh:true});assert.equal(calls.length,4);
  assert(calls[0].signal.aborted);assert.deepEqual(calls[0].headers,calls.at(-1).headers);
});
