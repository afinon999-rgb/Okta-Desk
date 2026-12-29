import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {api,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {refreshRequests} from '../src/client/refresh.js';
import {readChatPage} from '../src/client/chat-request.js';
import {watchPlayback} from '../src/client/media-wait.js';

const flush=async()=>{for(let i=0;i<32;i++)await Promise.resolve();};
function browser(t,fetch){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  globalThis.window=Object.assign(new EventTarget(),{location:{hash:'#topics/test'}});
  globalThis.document=Object.assign(new EventTarget(),{hidden:false});
  t.mock.method(globalThis,'fetch',fetch);
  t.after(()=>{
    const listeners=['online','desk-read-ready'].map(k=>getEventListeners(window,k).length);
    listeners.push(getEventListeners(document,'visibilitychange').length);
    delete globalThis.window;delete globalThis.document;
    assert.deepEqual(listeners,[0,0,0]);
    assert(!webRequestPending());
  });
}
for(const path of ['entries?kind=lesson','work-materials','warehouses','support','support/messages?id=3','thread?id=test&history=shared','chat/target?seq=4','chat/participants','chat/search']){
  test('one interrupted screen GET resumes with the same URL and fresh complete data '+path,async t=>{
    const urls=[];
    browser(t,async(url,init)=>{
      assert(!init.method);urls.push(url);
      return new Response(urls.length===1?'{"partial":':'{"fresh":true}');
    });
    const data=path.startsWith('thread?')?readChatPage(path,null).then(page=>page.value):api(path);
    await flush();assert.equal(urls.length,1);
    t.mock.timers.tick(750);await flush();
    assert.deepEqual(await data,{fresh:true});
    assert.deepEqual(urls,['/api/'+path,'/api/'+path]);
  });
}
for(const path of ['recipes/drive','schedule/published'])test('continuous progress beats the old fixed 12s limit '+path,async t=>{
  let stream,count=0;
  browser(t,async()=>{count++;return new Response(new ReadableStream({start(c){stream=c;}}));});
  const data=api(path);await flush();
  for(const part of ['[1,','2,','3,','4]']){
    stream.enqueue(new TextEncoder().encode(part));await flush();
    t.mock.timers.tick(4700);await flush();
  }
  stream.close();
  assert.deepEqual(await data,[1,2,3,4]);assert.equal(count,1);
});
for(const event of ['online','visible','activity','abort','account','route','exhausted']){
  test('bounded screen recovery after two resets '+event,async t=>{
    let count=0;
    browser(t,async path=>{
      if(path==='/api/activity')return new Response('{}');
      if(++count<3||event==='exhausted')throw new Error('reset');
      return new Response('{"ok":1}');
    });
    const controller=new AbortController();
    const data=api('chat/search',undefined,controller.signal);
    await flush();t.mock.timers.tick(750);await flush();assert.equal(count,2);
    document.hidden=true;window.dispatchEvent(new Event('online'));await flush();assert.equal(count,2);
    document.hidden=false;
    if(event==='abort')controller.abort();
    if(event==='account')setClientWorkspace('fest','test2');
    if(event==='route')window.location.hash='#overview';
    if(event==='activity')await api('activity');
    else if(event==='visible')document.dispatchEvent(new Event('visibilitychange'));
    else window.dispatchEvent(new Event('online'));
    if(['abort','account','route','exhausted'].includes(event))await assert.rejects(data);
    else assert.deepEqual(await data,{ok:1});
    window.dispatchEvent(new Event('online'));t.mock.timers.tick(30000);await flush();
    assert.equal(count,['abort','account','route'].includes(event)?2:3);
  });
}
for(const status of [401,403,404,409,429])test('no retry if a '+status+' response body hangs',async t=>{
  let calls=0;
  browser(t,async()=>{calls++;return new Response(new ReadableStream(),{status});});
  const outcomes=Promise.all([api('entries'),readChatPage('thread?id=test')].map(data=>assert.rejects(data,e=>e.status===status)));
  await flush();t.mock.timers.tick(30000);await flush();
  window.dispatchEvent(new Event('online'));await outcomes;
  assert.equal(calls,2);
});
test('a write or an unrelated operation never repeats on a link event',async t=>{
  const methods=[];
  browser(t,async(url,{method})=>{methods.push(method||'GET');throw new Error('reset');});
  for(const args of [['work-materials',{id:1}],['chat/send',{message:'test'}],['uploads/status']]){
    await assert.rejects(api(...args));
    window.dispatchEvent(new Event('online'));t.mock.timers.tick(10000);await flush();
  }
  assert.deepEqual(methods,['POST','POST','GET']);
});
test('a second genuine handoff can replace a silent reconnect, bursts cannot starve the next one',async t=>{
  t.mock.timers.enable({apis:['Date'],now:0});
  const reads=refreshRequests(),seen=[];
  const wake=()=>reads.run((current,signal)=>new Promise(resolve=>{seen.push({current,signal,resolve});signal.addEventListener('abort',()=>resolve());}));
  reads.reconnect(wake);await flush();
  t.mock.timers.tick(300);reads.reconnect(wake);await flush();assert.equal(seen.length,1);
  t.mock.timers.tick(1500);reads.reconnect(wake);await flush();assert.equal(seen.length,2);
  assert(seen[0].signal.aborted&&!seen[0].current());
  t.mock.timers.tick(1800);reads.reconnect(wake);await flush();assert.equal(seen.length,2);
  assert(seen[1].current());seen[1].resolve();await flush();
});
for(const mode of ['background','offline','unmounted','idle'])test('screen retry does not lose its listener during '+mode,async t=>{
  let calls=0;
  browser(t,async()=>{
    if(++calls===1)throw Error('reset');
    return Response.json({loaded:true});
  });
  const control=new AbortController();
  const response=api('warehouses',undefined,mode==='idle'?undefined:control.signal);
  await flush();
  if(mode==='offline'){
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    t.after(()=>{delete navigator.onLine;});
  }else document.hidden=true;
  const noRestore=['unmounted','idle'].includes(mode);
  const rejected=noRestore?assert.rejects(response):null;
  if(mode==='unmounted')control.abort();
  t.mock.timers.tick(mode==='offline'?8900:30000);await flush();
  assert.equal(calls,1);
  document.hidden=false;
  if(mode==='offline')delete navigator.onLine;
  if(mode==='background')document.dispatchEvent(new Event('visibilitychange'));
  else window.dispatchEvent(new Event('online'));
  if(noRestore)await rejected;
  else assert.deepEqual(await response,{loaded:true});
  assert.equal(calls,noRestore?1:2);
});
test('a late first byte is allowed but an opening thread with a stuck partial body is released',async t=>{
  let stream,count=0;
  browser(t,()=>new Promise(resolve=>setTimeout(()=>{
    count++;resolve(new Response(new ReadableStream({start(c){stream=c;}})));
  },7900)));
  const response=readChatPage('thread?id=test',null,undefined,undefined,true);
  await flush();t.mock.timers.tick(7900);await flush();
  stream.enqueue(new TextEncoder().encode('{"messages":['));await flush();
  t.mock.timers.tick(6200);await flush();
  assert(webRequestPending());
  const rejected=assert.rejects(response,error=>error.code==='chat_timeout');
  t.mock.timers.tick(400);await rejected;
  assert.equal(count,1);
});
test('a failed wallet poll reports a persistent failure in time to keep the draft editable',async t=>{
  let calls=0;
  browser(t,async()=>{calls++;throw Error('reset');});
  const result=assert.rejects(api('expenses'),/Нет связи/);
  await flush();t.mock.timers.tick(750);await flush();
  assert.equal(calls,2);
  t.mock.timers.tick(2100);await flush();await result;
  assert.equal(calls,3);
  window.dispatchEvent(new Event('online'));await flush();assert.equal(calls,3);
});
for(const name of ['warehouses','recipes/drive','chat/forward-targets','home-materials','schedule/extra-hours']){
  test('a mounted '+name+' still wakes after a 16 s outage without background traffic',async t=>{
    let calls=0;
    browser(t,async()=>{if(++calls===1)throw Error('offline');return Response.json({ready:true});});
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    t.after(()=>{delete navigator.onLine;});
    const result=api(name,undefined,new AbortController().signal);
    await flush();t.mock.timers.tick(16000);await flush();
    assert.equal(calls,1);
    delete navigator.onLine;window.dispatchEvent(new Event('online'));await flush();
    assert.deepEqual(await result,{ready:true});assert.equal(calls,2);
  });
}

test('a silent partial media response expires only after 12 seconds without progress while playing',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const media=Object.assign(new EventTarget(),{paused:true,readyState:0});
  const emit=type=>media.dispatchEvent(new Event(type)),failures=[];
  const stop=watchPlayback(media,element=>failures.push(element));
  emit('waiting');t.mock.timers.tick(15000);
  media.paused=false;
  emit('play');emit('waiting');t.mock.timers.tick(11000);
  emit('progress');t.mock.timers.tick(11999);
  assert.deepEqual(failures,[]);
  t.mock.timers.tick(1);
  assert.deepEqual(failures,[media]);
  stop();
});

test('media progress after playback, pause, failure or unmount cannot start a second failure timer',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const media=Object.assign(new EventTarget(),{paused:false,readyState:1});
  const emit=type=>media.dispatchEvent(new Event(type));
  const stop=watchPlayback(media,()=>assert.fail('stale media timeout'));
  for(const name of ['playing','pause','error','ended']){
    emit('waiting');emit(name);emit('progress');t.mock.timers.tick(15000);
  }
  media.readyState=4;emit('play');t.mock.timers.tick(15000);
  media.readyState=0;emit('waiting');stop();emit('play');t.mock.timers.tick(15000);
  assert.equal(getEventListeners(media,'play').length,0);
  assert.equal(getEventListeners(media,'waiting').length,0);
});
