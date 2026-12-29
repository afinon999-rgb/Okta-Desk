import test from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {apiWithTimeout,webRequestPending} from '../src/client/api.js';
import {readChatPage} from '../src/client/chat-request.js';
import {activityResponse,compressRead} from '../src/server/state-response.js';
import {watchEntryFailure} from '../src/client/startup-recovery.js';

const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};

for(const route of ['thread','activity','state'])test(route+' accepts a split UTF-8 transfer after a handoff, never a partial snapshot',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  let stream,options,resolved=false;
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    options=init;
    return new Response(new ReadableStream({start(controller){stream=controller;}}));
  });
  const result=route==='thread'?readChatPage('thread?id=test',null).then(page=>page.value):apiWithTimeout(route+'?test').result;
  result.then(()=>{resolved=true;});
  await flush();
  const data={text:'Привет ☕️'},bytes=new TextEncoder().encode(JSON.stringify(data));
  stream.enqueue(bytes.slice(0,10));await flush();
  t.mock.timers.tick(13200);await flush();
  assert.equal(options.priority,route==='activity'?'low':'high');
  assert(!options.signal.aborted&&!resolved&&webRequestPending());
  stream.enqueue(bytes.slice(10));stream.close();
  assert.deepEqual(await result,data);assert(!webRequestPending());
});

for(const mode of ['headers','stall','trickle','cancel'])test('streamed state has a bounded lifetime — '+mode,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  let stream,cancelled=false;
  t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({
    start(c){stream=c;},cancel(){cancelled=true;}
  })));
  const {result,abort}=apiWithTimeout('state');
  const rejected=assert.rejects(result,e=>mode==='cancel'?e.cancelled===true:e.code==='request_timeout');
  await flush();
  const chunk=async()=>{stream.enqueue(Uint8Array.of(32));await flush();};
  if(mode==='headers')t.mock.timers.tick(12000);
  if(mode==='stall'){await chunk();t.mock.timers.tick(20000);}
  if(mode==='trickle'){
    for(let i=0;i<9;i++){await chunk();t.mock.timers.tick(10000);await flush();}
  }
  if(mode==='cancel'){await chunk();abort();}
  await rejected;assert(cancelled);assert(!webRequestPending());
});

test('compressed authorized pages retain bytes and weak validators, device handoffs stay uncompressed',async()=>{
  const text='Сообщение '.repeat(700);
  const request=new Request('https://desk.test/api/thread',{headers:{'Accept-Encoding':'br, gzip'}});
  const response=await compressRead(request,new Response(text,{headers:{ETag:'"read"','Cache-Control':'no-store'}}));
  assert.equal(response.headers.get('ETag'),'W/"read"');
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  assert.equal(response.headers.get('Content-Encoding'),'gzip');
  assert.equal(gunzipSync(await response.arrayBuffer()).toString(),text);
  for(const device_requests of [[],[{id:'test'}]]){
    const body=await activityResponse(request,{text,device_requests});
    assert.equal(body.headers.get('Content-Encoding'),device_requests.length?null:'gzip');
  }
});

test('a background entry error waits until visible, rechecks guards, and retries at most once',()=>{
  for(const guard of ['none','ready','choice','draft','manual','pagehide']){
    const script=new EventTarget(),win=new EventTarget(),link=new EventTarget(),doc=new EventTarget();
    let failure,timer,marker,reloads=0,draft=false;
    const gate={dataset:{},querySelector:()=>null},root={hasChildNodes:()=>false},fallback={dataset:{},querySelector:()=>link};
    script.getAttribute=()=>'/assets/okta-desk-ABCD1234.js';
    script.addEventListener=(_,fn)=>{failure=fn;};
    Object.assign(win,{navigator:{onLine:true},location:{reload:()=>reloads++},
      setTimeout:fn=>{timer=fn;return 1;},clearTimeout:()=>{},
      sessionStorage:{getItem:()=>marker,setItem:(_,value)=>{marker=value;}}});
    Object.assign(doc,{hidden:true,defaultView:win,documentElement:{dataset:{}},
      querySelector:s=>s.startsWith('script')?script:draft?{}:null,
      getElementById:id=>id==='root'?root:id==='session-check'?gate:fallback});
    watchEntryFailure(doc);failure({isTrusted:true});timer();
    doc.dispatchEvent(new Event('visibilitychange'));assert.equal(reloads,0);
    if(guard==='ready')doc.documentElement.dataset.startupReady='true';
    if(guard==='choice')gate.dataset.launchChoice='topics';
    if(guard==='draft')draft=true;
    if(guard==='manual')link.dispatchEvent(new Event('click'));
    if(guard==='pagehide')win.dispatchEvent(new Event('pagehide'));
    doc.hidden=false;
    for(let i=0;i<3;i++)doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(reloads,Number(guard==='none'),guard);
  }
});
