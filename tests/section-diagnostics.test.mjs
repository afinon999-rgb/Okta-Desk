import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {renderSummary} from '../scripts/section-summary.mjs';
import {validSectionEvent,sectionArea} from '../src/section-codes.js';
import {bindDiagnostics,watchRead,sectionEvent} from '../src/client/section-diagnostics.js';
import {reportSection} from '../src/client/deferred-resource.js';
import {api,setClientWorkspace} from '../src/client/api.js';

const build='a'.repeat(64),privateMarker='PRIVATE_ID';
function browser(t){
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1800000000000});
  const requests=[],window=new EventTarget(),navigator={onLine:true,connection:{type:'cellular'},userAgent:'OktaDeskMobile'};
  let fail=false;
  async function fetch(url,options){
    assert.equal(url,'/api/support/diagnostics');
    assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.redirect,'error');
    assert.equal(options.method,'POST');assert.equal(options.credentials,'same-origin');
    requests.push({body:JSON.parse(options.body),headers:options.headers});
    if(fail)throw Error(privateMarker);
    return Response.json({ok:true});
  }
  const document={querySelector:()=>({content:build}),getElementById:id=>({textContent:id==='desk-lazy-modules'?'[]':'{"styles":[]}'})};
  t.after(()=>bindDiagnostics(''));
  for(const [name,value] of Object.entries({window,navigator,document,fetch})){
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
    t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
  }
  bindDiagnostics('brew','fixture-A');
  return {requests,window,navigator,fetch,fail:v=>{fail=v;},tick:async ms=>{t.mock.timers.tick(ms);await setImmediate();}};
}

test('failed sections send only closed codes, offline recovery, no healthy polling, no reads of browser storage',async t=>{
  const {navigator,window,tick,requests}=browser(t);
  const read=path=>watchRead(path+'?id='+privateMarker+'&q='+privateMarker);
  read('state').end();read('thread').end({cancelled:true});
  read('chat/search').end({name:'AbortError'});
  assert.equal(watchRead('unsupported/'+privateMarker),undefined);
  window.dispatchEvent(new Event('online'));await tick(1e6);assert.equal(requests.length,0);
  navigator.onLine=false;
  const page=read('thread');page.headers(200);page.body(()=>{})();
  await tick(7000);
  page.end({code:'chat_timeout',message:privateMarker});
  const retry=read('thread');retry.headers(200);retry.end();
  reportSection(new TypeError(privateMarker),null,'Chats',true);
  await tick(5000);assert.equal(requests.length,0);
  navigator.onLine=true;
  for(const event of ['online','online','desk-read-ready'])window.dispatchEvent(new Event(event));
  await tick(950);assert.equal(requests.length,1);
  const {body}=requests[0];
  assert.equal(body.build,build);assert.equal(body.events.length,3);assert(body.events.every(validSectionEvent));
  assert.deepEqual(body.events[0],['thread','stream','deadline',200,7,'offline','android',0,-1]);
  assert.equal(body.events[1][2],'recovered');
  assert.deepEqual(body.events[2].slice(0,3),['Chats','render','type']);
  assert.doesNotMatch(JSON.stringify(body),/PRIVATE_ID|fixture-A|http:|https:|TypeError/);
  window.dispatchEvent(new Event('desk-read-ready'));await tick(300000);assert.equal(requests.length,1);
});
test('a lost acknowledgment reuses the same nonce, old batches expire and accounts cannot inherit each other’s errors',async t=>{
  const {tick,requests,window,navigator,fail}=browser(t);
  fail(true);watchRead('chat/search?q='+privateMarker).end(Error(privateMarker));
  await tick(1200);assert.equal(requests.length,1);
  await tick(130000);assert.equal(requests.length,1);
  fail(false);window.dispatchEvent(new Event('online'));await tick(1200);
  assert.equal(requests.length,2);assert.equal(requests[1].body.nonce,requests[0].body.nonce);
  navigator.onLine=false;
  const late=watchRead('thread');
  sectionEvent('payroll','headers','network',Date.now());
  bindDiagnostics('brew','fixture-B');late.end(Error(privateMarker));
  navigator.onLine=true;window.dispatchEvent(new Event('online'));await tick(180000);assert.equal(requests.length,2);
  navigator.onLine=false;sectionEvent('state','headers','network',Date.now());
  await tick(25*3600000);
  navigator.onLine=true;window.dispatchEvent(new Event('online'));await tick(1200);assert.equal(requests.length,2);
  bindDiagnostics('fest','fixture-B');sectionEvent('thread','headers','network',Date.now());
  await tick(1200);assert.equal(requests.length,2);
});
test('different 5-minute slots, truncated JSON, HTTP status, recovery and bounded queues',async t=>{
  const {tick,requests,window,navigator}=browser(t);
  navigator.onLine=false;
  const error=watchRead('thread?before=34&id=secret');error.headers(200);error.end({invalidJson:true,invalidBody:true});
  await tick(360000);
  for(let n=0;n<40;n++){
    const q=watchRead('thread?around=567');q.headers(500+n);q.end({status:500+n});
  }
  navigator.onLine=true;window.dispatchEvent(new Event('online'));
  await tick(1000);await tick(31000);
  assert.equal(requests.length,2);assert.equal(requests[0].body.age,1);
  assert.equal(requests[1].body.age,0);assert.equal(requests[1].body.events.length,8);
  assert.deepEqual(requests[0].body.events[0].slice(0,4),['history','body','json',200]);
  assert.deepEqual(requests[1].body.events[0].slice(0,4),['around','body','http',500]);
});
test('failed message write is classified once, never replayed, no recursion on a failed diagnostics request',async t=>{
  const {tick,requests,fetch}=browser(t);let writes=0;
  setClientWorkspace('brew','fixture-A');
  globalThis.fetch=async(path,options)=>{
    if(path.startsWith('/api/message?')){writes++;throw Error(privateMarker);}
    return fetch(path,options);
  };
  await assert.rejects(api('message?topic='+privateMarker,{body:privateMarker}));
  await tick(1200);await tick(60000);
  assert.equal(writes,1);assert.equal(requests.length,1);
  assert.deepEqual(requests[0].body.events[0].slice(0,3),['message','write','network']);
  assert(!JSON.stringify(requests).includes(privateMarker));
  setClientWorkspace('');
});
test('technical reader refuses untrusted values and maps files only for the matching build',()=>{
  const html='<meta name="okta-desk-build" content="'+build+'"/><script id="desk-lazy-modules">["/assets/chat-ABCDEFGH.js"]</script><script id="desk-lazy-bytes">{"styles":[]}</script>';
  const item={at:1800000000000,build,area:'Chats',stage:'js',cause:'http',status:503,seconds:1,
    link:'wifi',surface:'web',attempt:0,file:0,hits:1,incident:'b'.repeat(16)};
  const render=patch=>renderSummary({items:[{...item,...patch}],truncated:false},html);
  assert.match(render({}),/chat-ABCDEFGH.js/);assert.doesNotMatch(render({build:'other'}),/chat-ABCDEFGH/);
  assert.doesNotMatch(render({extra:privateMarker}),/PRIVATE_ID/);
  for(const field of Object.keys(item))assert.throws(()=>render({[field]:privateMarker}));
});
test('the first registered script frame yields only an index and numeric offsets',async t=>{
  const {tick,requests}=browser(t);
  document.getElementById=id=>({textContent:id==='desk-lazy-modules'?'["/assets/chat-ABCDEFGH.js"]':'{"styles":[]}'});
  const failure=new TypeError(privateMarker);
  failure.stack='TypeError: '+privateMarker+'\n    at fn (https://test.invalid/assets/chat-ABCDEFGH.js:12:785)';
  reportSection(failure,null,'Chats',true);
  await tick(950);
  const event=requests[0].body.events[0];
  assert.deepEqual(event.slice(-3),[0,12,785]);assert(validSectionEvent(event));
  assert(!JSON.stringify(requests).includes('test.invalid'));
  for(const extra of [[-1,4],[1,1e9],[1,privateMarker]])assert(!validSectionEvent([...event.slice(0,9),...extra]));
});
test('a permanently unavailable collector stops after three attempts including fetch errors',async t=>{
  const {tick,requests,window,fail}=browser(t);
  fail(true);watchRead('thread').end(Error(privateMarker));
  for(let i=0;i<7;i++){
    window.dispatchEvent(new Event('desk-read-ready'));await tick(130000);
  }
  assert.equal(requests.length,3);assert.equal(new Set(requests.map(r=>r.body.nonce)).size,1);
});

test('chat write diagnostics distinguish known operations without arbitrary paths or identifiers',()=>{
  for(const area of ['read','mentions/read','chat/forward','direct','direct/group-member','topic/preference',
    'message/reaction','message/edit','message/delete','voice-message','video-message','chat-file-message']){
    assert.equal(sectionArea(area,true),area);
    assert.ok(validSectionEvent([area,'server','other',500,0,'unknown','server',0,-1]));
    assert.equal(sectionArea(area,false),undefined);
    assert.ok(!sectionArea(area+'/'+privateMarker,true).includes(privateMarker));
    assert.ok(!validSectionEvent([area+'/'+privateMarker,'server','other',500,0,'unknown','server',0,-1]));
  }
  assert.equal(sectionArea('support/diagnostics',true),undefined);
});
