import {test} from 'node:test';
import assert from 'node:assert/strict';
import {refreshRequests,pollWhileVisible,watchNetworkChange} from '../src/client/refresh.js';
import {apiWithTimeout} from '../src/client/api.js';
import {readChatPage} from '../src/client/chat-request.js';

const settle=async()=>{for(let i=0;i<80;i++)await Promise.resolve()};
function harness(t,transport) {
  globalThis.window=Object.assign(new EventTarget(),{location:{hash:'#topics/test'}});
  globalThis.document=Object.assign(new EventTarget(),{hidden:false});
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});
  const conn=Object.assign(new EventTarget(),{type:'wifi'}),log=[],stop=[];
  const tick=async ms=>{t.mock.timers.tick(ms);await settle()};
  t.mock.method(globalThis,'fetch',(url,{signal,method})=>{
    assert(!method);const route=url.split('?')[0].slice(5);
    log.push([Date.now(),route,'GET']);
    signal.addEventListener('abort',()=>log.push([Date.now(),route,'abort']));
    return transport(route,signal);
  });
  function mount(route,every) {
    const req=refreshRequests();
    const wake=()=>req.run(async(current,signal)=>{
      try {
        if(route==='thread')await readChatPage('thread?id=test&around=31',null,signal,req.response,true,req.progress);
        else await apiWithTimeout(route+'?chat=all',undefined,12000,{signal,current,retry:route==='state',onResponse:req.response,onProgress:req.progress}).result;
        if(current())log.push([Date.now(),route,'done']);
      } catch(e) {if(current()){req.failed(e);log.push([Date.now(),route,e.code||'error'])}}
    },true);
    stop.push(pollWhileVisible(every,wake,req.invalidate),watchNetworkChange(conn,()=>req.reconnect(wake)),req.invalidate);
  }
  t.after(()=>{for(const cleanup of stop)cleanup();delete globalThis.window;delete globalThis.document});
  return {mount,log,tick,change(){conn.type='cellular';conn.dispatchEvent(new Event('change'))}};
}
test('in progress responses before first network change',async t=>{
  const h=harness(t,(route,signal)=>new Response(new ReadableStream({start(c){
    c.enqueue(new TextEncoder().encode('{"ok":'));
    setTimeout(()=>{if(!signal.aborted){c.enqueue(new TextEncoder().encode('true}'));c.close()}},1000);
  }})));
  h.mount('thread',5000);h.mount('activity',6000);h.mount('state',15000);
  await settle();await h.tick(700);h.change();await settle();await h.tick(300);await h.tick(700);
  assert.equal(h.log.filter(e=>e[2]==='abort').length,0);
  assert.equal(h.log.filter(e=>e[2]==='GET').length,3);
});
test('black hole before headers only, working again after 1000ms',async t=>{
  const h=harness(t,()=>Date.now()<1000?new Promise(()=>{}):Response.json({ok:true}));
  h.mount('thread',5000);h.mount('activity',6000);
  await settle();for(const delta of [5000,1000,4000,2000,3000,3000])await h.tick(delta);
  assert.equal(h.log.filter(e=>e[0]===12000&&e[2].includes('timeout')).length,2);
});
test('simultaneous initial and recurring polls, all data healthy',async t=>{
  const h=harness(t,()=>Response.json({ok:true}));
  h.mount('thread',5000);h.mount('activity',6000);h.mount('state',15000);
  await settle();for(let sec=1;sec<=30;sec++)await h.tick(1000);
  const a=h.log.filter(e=>e[2]==='GET'&&(e[0]===0||e[0]===30000));assert.equal(a.length,6);
});
test('a stream that stopped progressing is superseded at network change',async t=>{
  let cnt=0;
  const h=harness(t,()=>++cnt===1?new Response(new ReadableStream({start(c){c.enqueue(Uint8Array.of(123));}})):Response.json({ok:true}));
  h.mount('thread',5000);await settle();await h.tick(1600);h.change();await settle();
  assert.deepEqual(h.log,[[0,'thread','GET'],[1600,'thread','abort'],[1600,'thread','GET'],[1600,'thread','done']]);
});
test('a stream failed after a coalesced handoff, the retry is released',async t=>{
  let cnt=0,stream;
  const h=harness(t,()=>++cnt===1?new Response(new ReadableStream({start(c){stream=c;c.enqueue(Uint8Array.of(123));}})):Response.json({ok:true}));
  h.mount('thread',5000);await settle();await h.tick(300);h.change();await settle();
  assert.deepEqual(h.log,[[0,'thread','GET']]);await h.tick(100);stream.error(new Error('reset'));await settle();
  assert.equal(h.log.filter(e=>e[2]==='GET').length,2);assert.equal(h.log.at(-1)[2],'done');
});

test('deferred handoff invalidates the parallel history request before replacing the interrupted stream',async()=>{
  const reads=refreshRequests(),history=new AbortController();
  const events=[];
  await reads.run(async()=>{
    reads.progress();
    reads.reconnect(()=>events.push(history.signal.aborted?'fresh':'stale'),()=>{events.push('abort');history.abort();});
    assert.deepEqual(events,[]);
    reads.failed(new Error('reset'));
  });
  assert.deepEqual(events,['abort','fresh']);
});
