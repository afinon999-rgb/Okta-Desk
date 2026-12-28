import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {ordinaryReadTimeout} from '../src/client/api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {api,apiWithTimeout,readWorkplaces,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {emailAuth} from '../src/client/email-session.js';
import {watchNetworkChange} from '../src/client/refresh.js';
import {loadShellStyle,watchStartupRecovery} from '../src/client/startup-recovery.js';

const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const clock=t=>t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
const ok=value=>({status:200,ok:true,json:async()=>value});
const stalled=()=>new Promise(()=>{});
function transport(t,stage){
 clock(t);
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push({url,...options});
  return stage==='fetch'?stalled():ok(stalled());
 });
 return calls;
}
async function deadline(t,operation,calls,ms){
 const rejected=assert.rejects(operation,error=>error.code==='request_timeout');
 await flush();assert.equal(calls.length,1);assert(webRequestPending());
 t.mock.timers.tick(ms-1);await flush();assert(!calls[0].signal.aborted);assert(webRequestPending());
 t.mock.timers.tick(1);await rejected;
 assert(calls[0].signal.aborted);assert(!webRequestPending());assert.equal(calls.length,1);
}
for(const stage of ['fetch','body']){
 for(const route of ['format/choose','format/switch','staff/contact','account/workplace','support','support/edit','support/feedback','support/update','support/messages']){
  test(route+' bounds '+stage+' without replaying a write',async t=>{
   const calls=transport(t,stage),data=route.startsWith('support')?new FormData():{};
   await deadline(t,api(route,data),calls,20000);
   assert.equal(calls[0].method,'POST');assert.equal(calls[0].url,'/api/'+route);
  });
 }
 for(const credentials of ['same-origin','omit'])test('email application '+credentials+' stalled '+stage,async t=>{
  const calls=transport(t,stage);
  await deadline(t,emailAuth('apply',{},credentials),calls,20000);
  assert.equal(calls[0].credentials,credentials);assert.equal(calls[0].url,'/api/auth/apply');
 });
 test('public workplace directory bounds '+stage+' without session headers',async t=>{
  const calls=transport(t,stage);setClientWorkspace('test','sample');
  await deadline(t,readWorkplaces('brew'),calls,12000);
  assert.equal(calls[0].url,'/api/auth/workplaces?format=brew');
  assert.equal(calls[0].credentials,'omit');assert.equal(calls[0].cache,'no-store');assert.equal(calls[0].headers,undefined);
 });
}
for(const [field,ms] of [['attachment',1200000],['file',1200000],['upload_session',60000]])test('support preserves the '+field+' budget',async t=>{
 const calls=transport(t,'body'),data=new FormData();data.append(field,'sample');
 await deadline(t,api('support/messages',data),calls,ms);
});
test('a directory lookup is cancelled when its form closes',async t=>{
 const calls=transport(t,'fetch'),controller=new AbortController();
 const done=assert.rejects(readWorkplaces('brew',controller.signal),e=>e.cancelled);
 await flush();controller.abort();await done;assert.equal(calls.length,1);assert(calls[0].signal.aborted);assert(!webRequestPending());
});
for(const status of [200,401,403,429])test('truncated state HTTP '+status+' retries only a recoverable read once',async t=>{
 clock(t);let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return {status,ok:status===200,json:async()=>{throw new SyntaxError('partial');}};});
 const {result}=apiWithTimeout('state',undefined,12000,{visible:()=>true});
 const rejected=assert.rejects(result,e=>e.status===status);
 await flush();assert.equal(calls,1);t.mock.timers.tick(750);await rejected;
 assert.equal(calls,status===200?2:1);assert(!webRequestPending());
});
test('a workspace change during state backoff discards the queued retry',async t=>{
 clock(t);let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return {status:200,ok:true,json:async()=>{throw new SyntaxError('partial');}};});
 const {result}=apiWithTimeout('state',undefined,12000,{visible:()=>true,current:()=>true});
 const done=assert.rejects(result,e=>e.invalidBody);await flush();assert.equal(calls,1);
 setClientWorkspace('changed','sample');t.mock.timers.tick(750);await done;assert.equal(calls,1);assert(!webRequestPending());
});
test('network handoff reconnects on transport changes, never on RTT alone, and detaches',()=>{
 const connection=new EventTarget();let calls=0;connection.type='wifi';
 const stop=watchNetworkChange(connection,()=>calls++);
 const change=properties=>{Object.assign(connection,properties);connection.dispatchEvent(new Event('change'));};
 change({rtt:400,effectiveType:'3g'});assert.equal(calls,0);
 change({type:'cellular'});change({type:'cellular'});assert.equal(calls,1);
 change({type:'none'});assert.equal(calls,1);change({type:'wifi'});assert.equal(calls,2);
 stop();change({type:'cellular'});assert.equal(calls,2);
});
test('a browser exposing only effectiveType can wake a stalled state read',()=>{
 const connection=new EventTarget();let calls=0;connection.effectiveType='3g';
 const stop=watchNetworkChange(connection,()=>calls++);
 connection.effectiveType='4g';connection.dispatchEvent(new Event('change'));assert.equal(calls,1);stop();
});
test('independent startup bundles share CSS and retry an unreadable stylesheet just once',async()=>{
 const links=[],href='/assets/okta-desk-ABCD1234.css',preload={href,getAttribute:()=>href};
 const doc={defaultView:{performance:{getEntriesByName:()=>[{}]}},getElementById:()=>preload,
  createElement:()=>({remove(){this.removed=true;}}),head:{append:link=>links.push(link)}};
 const ready=loadShellStyle(doc);assert.equal(loadShellStyle(doc),ready);assert.equal(links.length,1);
 links[0].sheet={get cssRules(){throw new Error('unreadable');}};links[0].onload();
 assert(links[0].removed);assert.equal(links[1].href,href+'?retry=1');
 links[1].onerror();assert.equal(await ready,false);assert.equal(links.length,2);
});

test('without Resource Timing the shell can load CSS and the startup link still reloads in place',async()=>{
 const frames=[],links=[],href='/assets/okta-desk-ABCD1234.css',preload={href,getAttribute:()=>href};
 let reloads=0,prevented=false,click;
 const retry={addEventListener:(name,fn)=>{if(name==='click')click=fn;},removeEventListener:()=>{click=null;}};
 const elements={'desk-shell-style':preload,'startup-fallback':{querySelector:()=>retry},root:{}};
 const win={performance:{},location:{reload:()=>reloads++},setTimeout:()=>1,clearTimeout(){},requestAnimationFrame:fn=>frames.push(fn)};
 const doc={defaultView:win,getElementById:id=>elements[id],createElement:()=>({}),head:{append:link=>links.push(link)}};
 const stop=watchStartupRecovery(doc),ready=loadShellStyle(doc);
 frames.shift()();frames.shift()();assert.equal(links.length,1);assert.equal(links[0].href,href);
 click({preventDefault:()=>{prevented=true;}});assert(prevented);assert.equal(reloads,1);
 links[0].sheet={cssRules:[{}]};links[0].onload();assert.equal(await ready,true);
 stop();assert.equal(click,null);
});

function directory(format){
 const source=readFileSync(new URL('../src/client/workplace.jsx',import.meta.url),'utf8');
 const win=new EventTarget(),changes=[];let stop;
 vm.runInNewContext(source.slice(source.indexOf('  useEffect('),source.indexOf('  const locations=')),{
   window:win,document:{hidden:false},Date,format,attempt:0,AbortController,ordinaryReadTimeout,readWorkplaces,
   useEffect:fn=>{stop=fn();},setDirectory:value=>changes.push(value)
 });
 return {changes,stop,online:()=>win.dispatchEvent(new Event('online'))};
}
for(const format of ['brew','fest'])for(const stage of ['fetch','body','503'])test(format+' public directory recovers '+stage+' on one online event without inheriting credentials',async t=>{
 clock(t);const calls=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push({url,...options});
  if(calls.length===1)return stage==='fetch'?stalled():stage==='body'?ok(stalled()):{ok:false,status:503};
  return ok({workplaces:[]});
 });
 const h=directory(format);await flush();t.mock.timers.tick(1000);h.online();h.online();await flush();
 assert.equal(h.changes.at(-1).format,format);assert(!h.changes.at(-1).error);assert.equal(calls.length,2);
 for(const call of calls){assert.equal(call.credentials,'omit');assert.equal(call.headers,undefined);assert.equal(call.cache,'no-store');}
 assert(!webRequestPending());h.stop();
});
test('directory replacement shares the original deadline and closing the form detaches online',async t=>{
 const calls=transport(t,'body'),h=directory('brew');await flush();t.mock.timers.tick(10000);h.online();await flush();
 t.mock.timers.tick(2000);await flush();assert(h.changes.at(-1).error);
 assert.equal(calls.length,2);assert(calls.every(call=>call.signal.aborted));assert(!webRequestPending());
 h.stop();const next=directory('fest');await flush();next.stop();next.online();await flush();assert.equal(calls.length,3);assert(!webRequestPending());
});
for(const status of [401,403,429])test('no automatic retry after directory HTTP '+status,async t=>{
 clock(t);let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return {ok:false,status};});
 const h=directory('brew');await flush();h.online();await flush();assert.equal(calls,1);h.stop();
});
