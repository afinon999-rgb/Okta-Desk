import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {renderSummary} from '../scripts/section-summary.mjs';
import {validSectionEvent,sectionArea} from '../src/section-codes.js';
import {bindDiagnostics,watchRead,sectionEvent,watchPushReceipt} from '../src/client/section-diagnostics.js';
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

test('diagnostic retries match the exact read in this session and expire after two minutes',async t=>{
  const {tick,requests}=browser(t);
  const a='thread?topic='+privateMarker,b='thread?topic=other';
  const stale=watchRead(a);
  watchRead(a).end(Error()); watchRead(b).end();
  await tick(950);assert.equal(requests[0].body.events.length,1);
  watchRead(a).end();await tick(31000);
  assert.equal(requests[1].body.events[0][2],'recovered');
  bindDiagnostics('');bindDiagnostics('brew','fixture-A');
  stale.end(Error());await tick(1000);assert.equal(requests.length,2);
  watchRead(a).end(Error());await tick(121000);watchRead(a).end();await tick(32000);
  assert.equal(requests.length,3);assert(!JSON.stringify(requests).includes(privateMarker));
});
test('a completed current read wakes a stuck offline hint. A hanging upload or JSON cannot lock the queue',async t=>{
  const {tick,window,requests,navigator,fetch}=browser(t);
  navigator.onLine=false;
  let invocation=0;
  globalThis.fetch=async(...args)=>{
    const normal=await fetch(...args);invocation++;
    if(invocation===1)return new Promise(()=>{});
    if(invocation===2)return {ok:true,json:()=>new Promise(()=>{})};
    return normal;
  };
  watchRead('activity').end(Error());await tick(1000);assert.equal(invocation,0);
  for(let n=1;n<=3;n++){
    window.dispatchEvent(new Event('desk-read-ready'));await tick(950);
    assert.equal(invocation,n);await tick(8100);await tick(120500);
  }
  assert.equal(new Set(requests.map(r=>r.body.nonce)).size,1);
  window.dispatchEvent(new Event('desk-read-ready'));await tick(950);assert.equal(invocation,3);
});
test('foreground delays distinguish waiting for headers, first data and a stalled download',async t=>{
  const {tick,requests}=browser(t);
  const one=watchRead('state'),two=watchRead('thread'),three=watchRead('news'),skip=watchRead('activity');
  two.headers(200);three.headers(200);three.body(()=>{})();
  await tick(10500);
  one.headers(200);one.end();two.body(()=>{})();two.end();three.end();skip.end({cancelled:true});
  await tick(1000);
  assert.deepEqual(requests[0].body.events.map(r=>r.slice(0,3)),[
    ['state','headers','slow'],['thread','body','slow'],['news','stream','slow']]);
  assert(requests[0].body.events.every(validSectionEvent));
});
test('a timed-out edit emits one safe code and never repeats the write',async t=>{
  const {tick,requests,fetch}=browser(t);let writes=0;
  setClientWorkspace('brew','fixture-A');
  globalThis.fetch=(path,options)=>{
    if(!path.startsWith('/api/message/edit'))return fetch(path,options);
    writes++;return new Promise(()=>{});
  };
  const failed=assert.rejects(api('message/edit',{body:privateMarker}),{code:'request_timeout'});
  await tick(0);await tick(20001);await failed;await tick(950);
  assert.equal(writes,1);assert.deepEqual(requests[0].body.events.map(r=>r.slice(0,3)),[['message/edit','write','deadline']]);
  assert(!JSON.stringify(requests).includes(privateMarker));setClientWorkspace('');
});

test('typed HTTP errors, delayed receipts and provider signals stay separate',async t=>{
  const {tick,requests}=browser(t);
  const read=watchRead('activity');read.headers(503);read.end({invalidJson:true});
  await tick(950);
  assert.deepEqual(requests[0].body.events[0].slice(0,4),['activity','body','httpFormat',503]);
  const event=['pushAndroid','server','pushCredentials',0,0,'unknown','server',0,-1];
  assert(validSectionEvent(event));
  for(const [index,value] of [[0,'pushApple'],[1,'write'],[2,'other'],[3,401],[5,'wifi'],[6,'android']])
    assert(!validSectionEvent(event.with(index,value)));
  const test=['push/android','write','unconfirmed',0,60,'unknown','android',0,-1];
  assert(validSectionEvent(test));assert(!validSectionEvent(test.with(0,'message')));
  assert(!validSectionEvent(test.with(2,'slow')));
});
test('failed direct and multipart uploads report only the phase and never cross a login',async t=>{
  const {watchWrite}=await import('../src/client/section-diagnostics.js');
  const {tick,requests}=browser(t);
  const old=watchWrite('uploads/part',true);
  bindDiagnostics('');bindDiagnostics('brew','fixture-A');
  old(Error(privateMarker),500);
  watchWrite('entry/upload',true)({code:'request_timeout'});
  watchWrite('uploads/part',true)(Error(privateMarker),503);
  watchWrite('uploads/part',true)({cancelled:true});
  await tick(950);
  assert.deepEqual(requests[0].body.events.map(r=>r.slice(0,4)),[
    ['entry/upload','write','deadline',0],['uploads/part','write','http',503]]);
  assert(!JSON.stringify(requests).includes(privateMarker));
});
test('sample counts do not confuse unknown client networks with server delivery',async()=>{
  const {sampleCounts}=await import('../src/section-codes.js');
  const summary=sampleCounts([{surface:'android',link:'cellular',cause:'deadline'},
    {surface:'server',link:'unknown',cause:'pushQueued',status:503},
    {surface:'standalone',link:'unknown',cause:'slow'}]);
  assert.deepEqual(summary,{timeout:1,slow:1,unavailable:1,cellular:1,unknown:1});
});
test('a different format cannot seed launch or complete a pending diagnostic in Brew',async t=>{
  const {tick,requests}=browser(t);
  bindDiagnostics('fest','fixture-A');
  watchRead('state').end(Error());
  const late=watchRead('state'),receipt=watchPushReceipt('push/android');
  bindDiagnostics('brew','fixture-A');late.end(Error());receipt();
  await tick(950);assert.equal(requests.length,0);
  watchRead('state').end(Error());await tick(950);
  assert.deepEqual(requests[0].body.events.map(r=>r[0]),['state']);
});
test('a stalled final scan reports one deadline even when each status read works',async t=>{
  const {uploadChunks}=await import('../src/client/chunk-upload.js');
  const {tick,requests,fetch}=browser(t);
  globalThis.fetch=async(path,options)=>path.startsWith('/api/uploads/')?
    Response.json({status:'checking',complete:false,received:1,parts:[0]}):fetch(path,options);
  const failed=assert.rejects(uploadChunks({},new Blob(['x'])),{code:'request_timeout'});
  await tick(0);await tick(240001);await failed;await tick(950);
  assert.deepEqual(requests.flatMap(r=>r.body.events.map(row=>row.slice(0,3))),[['uploads/status','write','deadline']]);
});

test('media diagnostics separate local file, permission and playback incidents without source data or late attribution',async t=>{
  const {watchMedia}=await import('../src/client/section-diagnostics.js');
  const {requests,tick}=browser(t);
  const camera=watchMedia('cameraCapture'),player=watchMedia('mediaPlayer'),file=watchMedia('mediaFile');
  camera('permissionDenied');camera('recorderFailed');player('noFrames');player('noFrames');file('unreadable');
  await tick(5000);
  assert.equal(requests.length,1);
  const events=requests[0].body.events;
  assert.equal(events.length,4);assert(events.every(validSectionEvent));
  for(const row of events){
    assert(!validSectionEvent([...row.slice(0,2),privateMarker,...row.slice(3)]));
    assert(!validSectionEvent([row[0],'headers',...row.slice(2)]));
    assert(!validSectionEvent(['state',...row.slice(1)]));
  }
  bindDiagnostics('brew','fixture-B');player('decodeFailed');await tick(310000);
  assert.equal(requests.length,1);
});

test('closed check codes never accept arbitrary failure text, URLs, extra fields or server origin',()=>{
  for(const [area,cause,status] of [['apkUpdate','invalidVersion',0],['webUpdate','http',502],['workerUpdate','deadline',0],
    ['notificationSync','browserFailed',0],['storageUpdate','blockedStorage',0],['storageUpdate','staleBuild',0]]){
    const row=[area,'check',cause,status,3,'cellular','android',0,-1];
    assert(validSectionEvent(row));
    for(const [i,v] of [[0,'section'],[1,'write'],[2,privateMarker],[3,200],[6,'server'],[7,1],[8,0]]){
      assert(!validSectionEvent(row.with(i,v)));
    }
    assert(!validSectionEvent([...row,1,1]));
  }
  assert(!validSectionEvent(['webUpdate','check','staleBuild',0,1,'wifi','web',0,-1]));
  assert.equal(sectionArea('activity/notifications',true),'activity/notifications');
  assert.equal(sectionArea('entry/publish',true),'entry/publish');
});

test('observed checks, failure deduplication and recovery stay local to one visible login',async t=>{
  const {watchCheck}=await import('../src/client/section-diagnostics.js');
  const {requests,tick}=browser(t);
  watchCheck('workerUpdate')();
  const stopped=watchCheck('apkUpdate');
  bindDiagnostics('brew','fixture-B');
  stopped('network');
  await tick(5000);assert.equal(requests.length,0);
  watchCheck('webUpdate')('http',503);watchCheck('webUpdate')('http',503);
  await tick(1000);
  assert.deepEqual(requests[0].body.events,[['webUpdate','check','http',503,0,'cellular','android',0,-1]]);
  watchCheck('webUpdate')('http',503);await tick(31000);assert.equal(requests.length,1);
  watchCheck('webUpdate')();watchCheck('webUpdate')();
  await tick(1000);
  assert.deepEqual(requests[1].body.events,[['webUpdate','check','recovered',0,0,'cellular','android',0,-1]]);
});

test('diagnostic search filters events before grouping, exposes codes and distinguishes receipt-time version',async()=>{
  const {diagnosticList,emptyFilters,headline,areaNames}=await import('../src/client/diagnostic-list.js');
  const one={incident:'deadbeef503',status:200,area:'thread',stage:'done',cause:'recovered',surface:'web',link:'unknown',build};
  const two={...one,area:'webUpdate',stage:'check',cause:'http',status:503,build:'other',link:'cellular',surface:'android'};
  const rows=[one,two,{...one,area:'activity',incident:'beef',surface:'server',stage:'server',cause:'other'}];
  const find=f=>diagnosticList(rows,{...emptyFilters,...f});
  assert.equal(headline(find({}).groups[0][1]),two);
  assert.equal(find({link:'unknown'}).count,1);
  assert.equal(find({version:'current',surface:'android'}).count,0);
  for(const text of ['версия','webupdate','HTTP 503','503','webUpdate / http','deadbeef ошибку','проверка 503',build]){
    const result=find({text});
    assert.equal(result.count,text===build?2:1);
    if(text!==build)assert.equal(result.counts.unavailable,1);
  }
  for(const name of ['StaffDesk','OwnerProfile','SecurityAlerts','VoiceRecorder','activity/notifications','storageUpdate'])assert(areaNames[name]);
});

test('only mapped runtime frames are sent, with distinct positions, no rejection text, account or source URL',async t=>{
  const {window,requests,tick}=browser(t);
  const old=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{value:{origin:'https://demo.test'},configurable:true});
  t.after(()=>old?Object.defineProperty(globalThis,'location',old):delete globalThis.location);
  const main='/assets/okta-desk-ABCDEF23.js',chunk='/assets/chat-ABCDEF23.js';
  document.getElementById=id=>({textContent:JSON.stringify({'desk-lazy-modules':[chunk,main],'desk-lazy-bytes':{styles:[]},'desk-shell-imports':[]}[id])});
  document.querySelector=selector=>selector.startsWith('script')?{getAttribute:()=>main}:{content:build};
  const emit=(filename,colno=3)=>window.dispatchEvent(Object.assign(new Event('error'),{filename,lineno:2,colno,error:new TypeError(privateMarker)}));
  const reject=stack=>window.dispatchEvent(Object.assign(new Event('unhandledrejection'),{reason:Object.assign(new ReferenceError(privateMarker),{stack})}));
  emit('https://outside.test'+main);emit(location.origin+chunk+'?q='+privateMarker);emit(location.origin+chunk,0);
  emit(location.origin+'/assets/unknown-ABCDEF23.js');emit(location.origin+main);emit(location.origin+main,4);
  reject('ReferenceError: '+privateMarker+'\n    at x (https://demo.test'+chunk+'?retry=2:1:22)');
  reject('callback@https://demo.test'+chunk+':1:23');
  reject('callback@file:///outside.js:1:5\ncallback@https://demo.test'+chunk+':1:25');
  reject('TypeError: fixture@https://demo.test'+chunk+':3:333\n    at https://outside.test'+chunk+':1:1');
  reject('ReferenceError: '+privateMarker+'\n    at https://outside.test'+chunk+':2:3\n    at https://demo.test'+chunk+':1:24');
  await tick(1000);
  const packet=requests[0].body;
  assert.deepEqual(packet.events.map(row=>[row[0],row[2],...row.slice(8)]),[
    ['runtimeError','type',1,2,3],['runtimeError','type',1,2,4],
    ['runtimePromise','reference',0,1,22],['runtimePromise','reference',0,1,23]]);
  for(const row of packet.events){
    assert(validSectionEvent(row));assert(!validSectionEvent(row.slice(0,9)));assert(!validSectionEvent(row.with(10,0)));
  }
  for(const mark of [privateMarker,'fixture-A','demo.test',chunk])assert(!JSON.stringify(packet).includes(mark));
  bindDiagnostics('fest','fixture-A');emit(location.origin+main,6);await tick(31000);assert.equal(requests.length,1);
});

test('182: network change and concurrent success stay with the failing operation, not a person',async t=>{
  const {navigator,window,tick,requests}=browser(t);
  const chat=watchRead('thread?id='+privateMarker);
  window.dispatchEvent(new Event('offline'));
  navigator.connection.type='wifi';
  const peer=watchRead('state');peer.headers(200);peer.end();
  chat.end({code:'chat_timeout'});
  await tick(1000);
  const [event]=requests[0].body.events;
  assert.deepEqual(event,['thread','headers','deadline',0,0,'wifi','android',0,-1,'cellular',1,1]);
  assert(validSectionEvent(event));
  for(const [index,value] of [[9,privateMarker],[10,2],[11,'1'],[6,'server'],[1,'render']])assert(!validSectionEvent(event.with(index,value)));
  assert(!validSectionEvent([...event,0]));
  assert(!JSON.stringify(requests).includes(privateMarker));
  const other=watchRead('state');other.end(Error());await tick(31000);
  assert.equal(requests[1].body.events[0].length,9);
});
test('182: the same metadata error on a different network is observable and session-bound',async t=>{
  const {watchCheck}=await import('../src/client/section-diagnostics.js');
  const {navigator,tick,requests}=browser(t);
  navigator.connection.type='wifi';
  watchCheck('webUpdate')('network');watchCheck('webUpdate')('network');
  navigator.connection.type='cellular';
  watchCheck('webUpdate')('network');
  const late=watchCheck('apkUpdate');navigator.connection.type='wifi';
  late('deadline');
  await tick(1000);
  const rows=requests[0].body.events;
  assert.deepEqual(rows.map(x=>x[5]),['wifi','cellular','wifi']);
  assert.deepEqual(rows[2].slice(9),['cellular',0,0]);
  assert(rows.every(validSectionEvent));
  const next=watchCheck('webUpdate');bindDiagnostics('brew','fixture-B');next('deadline');
  await tick(32000);assert.equal(requests.length,1);
});
test('182: HTTP errors on a write keep the response code without retrying the submission',async t=>{
  const {tick,requests,fetch}=browser(t);let writes=0;
  setClientWorkspace('brew','fixture-A');
  globalThis.fetch=async(path,options)=>path.startsWith('/api/message?')?
    new Response(privateMarker,{status:[503,401,403][writes++]}):fetch(path,options);
  for(let n=0;n<3;n++)await assert.rejects(api('message?topic='+privateMarker,{body:privateMarker}));
  await tick(1200);await tick(60000);
  assert.equal(writes,3);assert.equal(requests.length,1);
  assert.deepEqual(requests[0].body.events.map(r=>r.slice(1,4)),[['write','httpFormat',503],['write','httpFormat',403]]);
  assert(requests[0].body.events.every(validSectionEvent));
  assert(!JSON.stringify(requests).includes(privateMarker));
  setClientWorkspace('');
});
test('182: mobile and live build filters distinguish unknown from proven observations',async()=>{
  const {diagnosticList,emptyFilters}=await import('../src/client/diagnostic-list.js');
  const row={incident:'aaa',surface:'web',link:'wifi',from:'cellular',offlineDuring:1,readDuring:1,stage:'headers',area:'thread',cause:'deadline',status:0,build};
  const items=[row,{...row,incident:'bbb',from:'wifi',link:'cellular',cause:'network',build:'other'},
    {...row,incident:'ccc',link:'cellular',from:undefined,cause:'recovered',build:'b'.repeat(64)}];
  const find=f=>diagnosticList(items,{...emptyFilters,...f},build);
  assert.equal(find({link:'cellular'}).count,3);
  assert.equal(find({text:'смена сети',version:'live'}).count,1);
  for(const from of ['offline','unknown']){
    assert.equal(diagnosticList([{...row,from}],{...emptyFilters,text:'смена сети'}).count,0);
  }
  assert.equal(find({version:'prior'}).count,1);
  assert.equal(find({version:'other'}).count,1);
  assert.deepEqual(find({}).mobile,{timeout:1,network:1});
  assert.equal(find({link:'wifi',version:'live'}).count,1);
  assert.equal(find({version:'live'}).groups[0][1][0],row);
  assert.equal(diagnosticList(items,{...emptyFilters,version:'live'}).count,0);
});

test('182: virtual 4g and unavailable network API never claim a cellular observation',async t=>{
  const {navigator,tick,requests}=browser(t);
  navigator.connection={effectiveType:'4g'};
  const first=watchRead('thread');
  Object.defineProperty(navigator,'connection',{get(){throw Error(privateMarker);}});
  first.end({code:'chat_timeout'});
  const next=watchRead('history');
  assert.equal(next,undefined);
  await tick(1000);
  assert.deepEqual(requests[0].body.events,[['thread','headers','deadline',0,0,'unknown','android',0,-1]]);
});
test('182: a completed read does not count as a parallel success for the check it woke',async t=>{
  const {watchCheck}=await import('../src/client/section-diagnostics.js');
  const {window,tick,requests,fetch}=browser(t);
  setClientWorkspace('brew','fixture-A');
  globalThis.fetch=async(path,options)=>path==='/api/state'?Response.json({}):fetch(path,options);
  let finish;
  window.addEventListener('desk-read-ready',()=>{finish=watchCheck('apkUpdate');});
  await api('state');
  finish('deadline');
  await tick(1000);
  assert.deepEqual(requests[0].body.events,[['apkUpdate','check','deadline',0,0,'cellular','android',0,-1]]);
  setClientWorkspace('');
});

for(const prior of [true,false])test('182: late JSON cannot wake peers or mark the same timed-out read successful, prior failure '+prior,async t=>{
  const {window,requests,fetch,tick}=browser(t);
  setClientWorkspace('brew','fixture-A');
  t.after(()=>setClientWorkspace(''));
  let now=Date.now(),ready=0,broken=prior;
  t.mock.method(Date,'now',()=>now);
  window.addEventListener('desk-read-ready',()=>ready++);
  globalThis.fetch=async(path,options)=>{
    if(path!=='/api/state')return fetch(path,options);
    if(broken){broken=false;throw new TypeError();}
    return {ok:true,status:200,async json(){now+=12001;return {viewer:{id:'fixture-A',active_format:'brew'}};}};
  };
  if(prior)await assert.rejects(api('state'));
  await assert.rejects(api('state'),e=>e.code==='request_timeout');
  await tick(1200);
  const rows=requests[0].body.events;
  assert.deepEqual(rows.map(row=>row[2]),prior?['network','deadline']:['deadline']);
  assert.equal(ready,0);assert(rows.every(row=>row.length===9));
});
