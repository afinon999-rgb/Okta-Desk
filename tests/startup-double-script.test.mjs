import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('double blocked external scripts keep a usable neutral startup screen in Chromium and WebKit',()=>{
 console.log(execFileSync('python3',[new URL('./startup-double-script-browser.py',import.meta.url).pathname],{encoding:'utf8'}).trim());
});

import assert from 'node:assert/strict';
import {watchEntryFailure} from '../src/client/startup-recovery.js';

test('startup recovery waits for a trusted failure and connectivity, protecting live forms and launch choices',()=>{
 for(const guard of ['root','draft','choice','storage','started','none']){
  let failure,online,delay,reloads=0,marker;
  const script={getAttribute:()=>'/assets/okta-desk-ABCD1234.js',addEventListener:(type,fn)=>{assert.equal(type,'error');failure=fn;}};
  const gate={dataset:{},querySelector:()=>null},root={hasChildNodes:()=>guard==='root'};
  const win={navigator:{onLine:false},location:{reload(){reloads++;}},
   setTimeout(fn){delay=fn;return 1;},clearTimeout(){delay=null;},
   addEventListener(type,fn){if(type==='online')online=fn;},removeEventListener(type){if(type==='online')online=null;},
   sessionStorage:{getItem(){return marker;},setItem(_,value){if(guard==='storage')throw Error('disabled');marker=value;}}};
  const doc={defaultView:win,documentElement:{dataset:{}},querySelector:selector=>selector.startsWith('script')?script:guard==='draft'?{}:null,
   getElementById:id=>id==='root'?root:id==='session-check'?gate:null};
  watchEntryFailure(doc);
  assert(!delay);failure({isTrusted:true});delay();assert.equal(reloads,0);assert(online);
  if(guard==='choice')gate.dataset.launchChoice='topics';
  if(guard==='started')doc.documentElement.dataset.startupReady='true';
  win.navigator.onLine=true;online();assert(!online);
  assert.equal(reloads,guard==='none'?1:0,guard);
 }
});

test('one visible startup retry on handoff protects drafts, gestures, session storage and the app',()=>{
  for(const guard of ['none','online','started','gesture','choice','draft','hidden','previous','late','manual','slow']){
    let reloads=0,timer;
    const win=new EventTarget(),connection=new EventTarget(),script=new EventTarget(),link=new EventTarget();
    connection.type='wifi';
    const root={hasChildNodes:()=>false},gate={dataset:{},querySelector:()=>null},fallback={dataset:{},querySelector:()=>link};
    let marker=guard==='previous'?'1':null;
    Object.assign(win,{navigator:{onLine:true,connection},location:{reload:()=>reloads++},
      setTimeout:fn=>{timer=fn;return 1;},clearTimeout:()=>{timer=null;},
      sessionStorage:{getItem:()=>marker,setItem:(_,value)=>{marker=value;}}});
    script.getAttribute=()=>'/assets/okta-desk-ABCD1234.js';
    const doc=Object.assign(new EventTarget(),{defaultView:win,documentElement:{dataset:{}},querySelector:s=>s.startsWith('script')?script:guard==='draft'?{}:null,
      getElementById:id=>id==='root'?root:id==='session-check'?gate:fallback});
    watchEntryFailure(doc);
    connection.effectiveType='3g';connection.dispatchEvent(new Event('change'));
    assert(!timer);
    if(guard==='slow')continue;
    if(guard==='online')win.dispatchEvent(new Event('online'));
    else{connection.type='cellular';connection.dispatchEvent(new Event('change'));}
    assert(timer);
    if(guard==='started')doc.documentElement.dataset.startupReady='true';
    if(guard==='late')gate.dataset.launchAppReady='true';
    if(guard==='gesture')gate._oktaLaunchGesture=Promise.resolve();
    if(guard==='choice')gate.dataset.launchChoice='topics';
    if(guard==='hidden')doc.hidden=true;
    if(guard==='manual')link.dispatchEvent(new Event('click'));
    // A one-shot timer has already left the queue when its callback runs.
    const fire=timer;timer=null;fire?.();
    win.dispatchEvent(new Event('online'));
    assert(!timer);assert.equal(reloads,Number(['none','online'].includes(guard)),guard);
    if(guard==='hidden'){
      doc.hidden=false;
      doc.dispatchEvent(new Event('visibilitychange'));
      doc.dispatchEvent(new Event('visibilitychange'));
      assert.equal(reloads,1);assert.equal(marker,'1');assert(!timer);
    }
  }
});

test('a silent stall checks one public descriptor after 30 quiet seconds and cancels on late progress',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  for(const guard of ['valid','progress','during','failed','held','draft','complete','hidden','budget','metered','malformed']){
    let reloads=0,marker=guard==='budget'?'1':null;
    const calls=[],resources=[],win=new EventTarget(),script=new EventTarget();
    const gate={dataset:{},querySelector:()=>null},root={hasChildNodes:()=>false};
    const service={};const descriptor=new Promise(resolve=>service.release=resolve);
    Object.assign(win,{
      navigator:{onLine:true,connection:{saveData:guard==='metered'}},
      location:{origin:'https://fixture.test',reload:()=>reloads++},
      performance:{now:Date.now,getEntriesByType:()=>resources},
      setTimeout,clearTimeout,sessionStorage:{getItem:()=>marker,setItem:(_,value)=>{marker=value;}},
      fetch:async(url,options)=>{calls.push({url,...options});return {ok:guard!=='failed',json:()=>descriptor};}
    });
    script.getAttribute=()=>'/assets/okta-desk-ABCD1234.js';
    const doc={defaultView:win,documentElement:{dataset:{}},querySelector:s=>s.startsWith('script')?script:
      guard==='draft'&&calls.length?{}:null,getElementById:id=>id==='root'?root:id==='session-check'?gate:null};
    const complete=()=>resources.push({name:'https://fixture.test/assets/chunk-12345678.js',responseEnd:Date.now()});
    watchEntryFailure(doc);
    t.mock.timers.tick(29999);assert.equal(calls.length,0);
    if(guard==='progress')complete();
    t.mock.timers.tick(1);
    if(guard==='progress'){
      assert.equal(calls.length,0);
      t.mock.timers.tick(29999);
    }
    if(['budget','metered'].includes(guard)){assert.equal(calls.length,0);continue;}
    const [request]=calls;
    assert.equal(request.url,'/desk-version.json');assert.equal(request.credentials,'omit');
    assert.equal(request.redirect,'error');assert.equal(request.referrerPolicy,'no-referrer');
    assert.equal(request.cache,'no-store');assert.equal(request.mode,'same-origin');assert.equal(request.method,undefined);
    if(guard==='held')t.mock.timers.tick(5000);
    if(guard==='complete')gate.dataset.launchAppReady='true';
    if(guard==='during')complete();
    if(guard==='hidden')doc.hidden=true;
    service.release({build:guard==='malformed'?'old':'a'.repeat(64)});
    for(let i=0;i<12;i++)await Promise.resolve();
    assert.equal(reloads,Number(['valid','progress'].includes(guard)),guard);
    if(guard==='held')assert(request.signal.aborted);
    t.mock.timers.tick(90000);assert.equal(calls.length,1);
  }
});

for(const guard of ['fetch','body','draft','pagehide','hidden'])test('182: stalled entry repair settles once with '+guard,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let marker,reloads=0,request,protectedField=false;
  const script=new EventTarget(),win=new EventTarget(),doc=new EventTarget(),late=Promise.withResolvers();
  const path='/assets/okta-desk-ABCD1234.js';
  const failure={};script.getAttribute=()=>path;script.addEventListener=(type,fn)=>{failure[type]=fn;};
  Object.assign(win,{navigator:{onLine:true},location:{origin:'https://test.invalid',reload:()=>reloads++},
    setTimeout,clearTimeout,performance:{getEntriesByName:()=>[{decodedBodySize:12}]},
    sessionStorage:{getItem:()=>marker,setItem:(_,v)=>{marker=v;}},
    fetch:async(url,opt)=>{assert.equal(url,path);assert.equal(opt.credentials,'omit');request=opt;
      return guard==='fetch'?late.promise:{ok:true,arrayBuffer:()=>late.promise};}});
  Object.assign(doc,{defaultView:win,documentElement:{dataset:{}},querySelector:s=>s.startsWith('script')?script:protectedField,
    getElementById:id=>id==='root'?{hasChildNodes:()=>false}:id==='desk-shell-bytes'?{textContent:JSON.stringify({[path]:50})}:null});
  watchEntryFailure(doc);failure.error({isTrusted:true});t.mock.timers.tick(350);await Promise.resolve();
  if(guard==='draft')protectedField=true;
  if(guard==='pagehide')win.dispatchEvent(new Event('pagehide'));
  if(guard==='hidden')doc.hidden=true;
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(4999);await flush();assert.equal(reloads,0);
  t.mock.timers.tick(1);await flush();assert(request.signal.aborted);
  assert.equal(reloads,Number(guard==='fetch'||guard==='body'));
  if(doc.hidden){doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));}
  late.resolve({ok:false});await flush();
  assert.equal(reloads,Number(!['draft','pagehide'].includes(guard)));
});
