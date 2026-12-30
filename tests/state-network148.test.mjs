import test from 'node:test';
import vm from 'node:vm';
import {clearDeviceData} from '../src/client/account-device.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {apiWithTimeout} from '../src/client/api.js';
import {refreshRequests,pollWhileVisible} from '../src/client/refresh.js';
import {initializeMobileSettings,loadLetterSettings,readDeviceSetting,writeDeviceSetting,mobileSaveState,mobileReadTimeout} from '../src/client/mobile-settings.js';
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};

for(const path of ['state?chat=1','activity?chat=all','activity?chat=all&before=99'])for(const stage of ['fetch','body'])test(path+' expires stalled '+stage+' and ignores a late result',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const late=deferred();let signal,calls=0,accepted=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{calls++;signal=options.signal;assert.equal(options.cache,'no-store');assert.equal(options.credentials,'same-origin');return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};});
  const request=apiWithTimeout(path),pending=request.result.then(()=>accepted++),rejected=assert.rejects(pending,e=>e.code==='request_timeout');
  await flush();t.mock.timers.tick(12000);await rejected;assert.equal(calls,1);assert.equal(signal.aborted,true);
  late.resolve(stage==='fetch'?Response.json({viewer:{id:'late'}}):{viewer:{id:'late'}});await flush();assert.equal(accepted,0);
});
test('state and activity recover on their normal visible poll after an ignored abort, without online or duplicate reads',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});const group=refreshRequests(),seen=[],late=deferred();let calls=0;
  t.mock.method(globalThis,'fetch',()=>++calls===1?late.promise:Promise.resolve(Response.json({revision:2})));
  const read=()=>group.run(async current=>{try{const value=await apiWithTimeout('state').result;if(current())seen.push(value.revision);}catch{}},true);
  const doc=new EventTarget();doc.hidden=false;const stop=pollWhileVisible(15000,read,()=>group.invalidate(),doc);
  await flush();assert.equal(calls,1);t.mock.timers.tick(12000);await flush();t.mock.timers.tick(3000);await flush();assert.equal(calls,2);assert.deepEqual(seen,[2]);
  late.resolve(Response.json({revision:1}));await flush();assert.deepEqual(seen,[2]);stop();
});
test('a push burst coalesces into one trailing refresh, retaining the final change and cancelling queued work at a privacy lock',async()=>{
  const group=refreshRequests(),holds=[],seen=[];let calls=0;
  const load=async current=>{calls++;const value=await new Promise(resolve=>holds.push(resolve));if(current())seen.push(value);};
  const first=group.run(load,true);await flush();
  for(let i=0;i<100;i++)group.run(load,false,true);
  assert.equal(calls,1);holds[0](1);await flush();assert.equal(calls,2);
  for(let i=0;i<100;i++)group.run(load,false,true);
  holds[1](2);await flush();assert.equal(calls,3);holds[2](3);await first;assert.deepEqual(seen,[1,2,3]);
  const locked=group.run(load,true);await flush();group.run(load,false,true);group.invalidate();holds[3](4);await locked;assert.equal(calls,4);assert.deepEqual(seen,[1,2,3]);
});
for(const status of [401,403,404])test('state deadline preserves HTTP '+status,async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({error:'Доступ закрыт'},{status}));
  await assert.rejects(apiWithTimeout('state').result,e=>e.status===status);
});
test('explicit cancellation releases a held body immediately and clears its timer',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});t.mock.method(globalThis,'fetch',async()=>({ok:true,status:200,json:()=>new Promise(()=>{})}));
  const request=apiWithTimeout('activity'),rejected=assert.rejects(request.result,e=>e.cancelled===true);await flush();request.abort();await rejected;
});
function mobile(){
  const opens=[],transactions=[];let closed=0;
  const db={close(){closed++;},transaction(store){
    const request={},tx={store,request,abort(){tx.aborted=true;tx.onabort?.();},objectStore(){return {openCursor:()=>request,get:key=>{tx.key=key;return request;},put:(value,key)=>{tx.key=key;tx.value=value;}};}};
    transactions.push(tx);return tx;
  }};
  const device={navigator:{userAgent:'Synthetic OktaDeskMobile OktaDesk/19'},indexedDB:{open(){const req={result:db};opens.push(req);return req;}},localStorage:{getItem:()=>null}};
  const open=()=>opens.at(-1).onsuccess();
  const complete=(value)=>{const tx=transactions.at(-1);tx.request.result=value?{key:'okta-test',value,continue(){}}:null;tx.request.onsuccess();tx.oncomplete();};
  return {device,opens,transactions,open,complete,get closed(){return closed;}};
}
test('Mobile startup bounds a stuck open, closes the late connection and can retry',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const h=mobile();const pending=initializeMobileSettings(h.device),rejected=assert.rejects(pending,e=>e.code==='request_timeout');
  await flush();t.mock.timers.tick(mobileReadTimeout);await rejected;assert.equal(mobileSaveState(h.device),'error');h.open();assert.equal(h.closed,1);
  const retry=initializeMobileSettings(h.device);await flush();assert.equal(h.opens.length,2);h.open();await flush();h.complete('recovered');await retry;
  assert.equal(mobileSaveState(h.device),'ready');assert.equal(readDeviceSetting('okta-test',h.device),'recovered');
});
test('Mobile startup commits no partial/late cursor values and preserves account-scoped private reads through a timeout',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const h=mobile();const initial=initializeMobileSettings(h.device),rejected=assert.rejects(initial,e=>e.code==='request_timeout');
  await flush();h.open();await flush();const old=h.transactions.at(-1);old.request.result={key:'okta-test',value:'partial',continue(){}};old.request.onsuccess();
  t.mock.timers.tick(mobileReadTimeout);await rejected;old.oncomplete();await flush();assert.equal(readDeviceSetting('okta-test',h.device),null);assert.equal(old.aborted,true);
  const retry=initializeMobileSettings(h.device);await flush();h.complete('saved');await retry;
  assert.deepEqual(h.transactions.map(tx=>tx.store),['settings','settings']);
  const privateRead=loadLetterSettings('a',h.device),privateRejected=assert.rejects(privateRead,e=>e.code==='request_timeout');await flush();const held=h.transactions.at(-1);
  assert.equal(held.store,'letter-receipts');assert.equal(held.key,'okta-letters/a');t.mock.timers.tick(mobileReadTimeout);await privateRejected;
  held.request.result='late-private';held.request.onsuccess();await flush();assert.equal(readDeviceSetting('okta-letters/a',h.device),null);
  const again=loadLetterSettings('a',h.device);await flush();const fresh=h.transactions.at(-1);fresh.request.result='saved-private';fresh.request.onsuccess();await again;
  assert.equal(readDeviceSetting('okta-letters/a',h.device),'saved-private');assert.equal(readDeviceSetting('okta-letters/b',h.device),null);
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');assert.doesNotMatch(app,/await loadLetterSettings\(r.viewer.id\)/);
  const privateSource=readFileSync(new URL('../src/client/letter-access.jsx',import.meta.url),'utf8');assert.match(privateSource,/await loadLetterSettings\(account\);\s+if\(!active\)return;/);
});

test('unavailable Mobile IDB quarantines old private storage and rejects replacement without blocking ordinary settings',async t=>{
  const h=mobile();h.device.indexedDB.open=()=>{throw new Error('IDB denied');};h.device.localStorage.getItem=key=>key==='okta-letters/a'?'stale-private':'ordinary';
  await assert.rejects(initializeMobileSettings(h.device));
  assert.equal(readDeviceSetting('okta-letters/a',h.device),null);assert.equal(readDeviceSetting('ordinary',h.device),'ordinary');
  assert.equal(await writeDeviceSetting('okta-letters/a','replacement',h.device),false);assert.equal(readDeviceSetting('okta-letters/a',h.device),null);
});

test('account removal writes a tombstone without waiting for a private read and its late result cannot restore the key',async()=>{
  const h=mobile();h.device.localStorage.removeItem=()=>{};h.device.sessionStorage={removeItem(){}};
  const initial=initializeMobileSettings(h.device);await flush();h.open();await flush();h.complete();await initial;
  const read=loadLetterSettings('a',h.device);await flush();const held=h.transactions.at(-1);
  const removal=clearDeviceData('a',h.device);await flush();assert.equal(readDeviceSetting('okta-letters/a',h.device),null);
  held.request.result='old-private';held.request.onsuccess();await read;assert.equal(readDeviceSetting('okta-letters/a',h.device),null);
  const tombstone=h.transactions.find(tx=>tx.key==='okta-letters/a'&&tx.value===null);assert.ok(tombstone);
  for(const tx of h.transactions)if(Object.hasOwn(tx,'value'))tx.oncomplete();
  assert.ok((await removal).every(Boolean));await loadLetterSettings('a',h.device);assert.equal(readDeviceSetting('okta-letters/a',h.device),null);
});
test('the actual App refresh renders an authorized Mobile chat while its private IndexedDB is unavailable',async t=>{
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
  const start=app.indexOf(' const refresh=useCallback('),end=app.indexOf(' React.useLayoutEffect(()=>{',start),states=[];
  t.mock.method(globalThis,'fetch',async()=>Response.json({viewer:{id:'mobile-fixture',active_format:'brew',staff_access:true,auth_method:'email'}}));
  const noop=()=>{};const context=vm.createContext({useCallback:fn=>fn,requests:refreshRequests(),URLSearchParams,apiWithTimeout,region:'kmv',day:'2030-01-01',overview:false,chatPage:true,festBell:false,Chats:{preload:async()=>{}},materialCardsOnly:true,compactState:true,branch:'',focusedTask:'',alarmDay:'',installedApple:()=>false,window:{},document:{getElementById:()=>({hidden:false})},boundAccount:{current:null},boundFormat:{current:null},expectedMember:'',clearWorkspaceView:noop,onUnauthorized:()=>assert.fail('authorized account'),cover:noop,reveal:noop,confirmLaunchNavigation:()=>null,hasLaunchDraft:()=>false,setData:fn=>states.push(fn(null)),shareSnapshot:(_a,b)=>b,setFault:noop,forgetLaunchNavigation:noop,setDialog:noop,setToast:noop,setClientWorkspace:noop});
  vm.runInContext(app.slice(start,end)+';globalThis.refreshApp=refresh;',context);
  await context.refreshApp();assert.equal(states.length,1);assert.equal(states[0].viewer.id,'mobile-fixture');
});

for(const [format,festBell] of [['brew',false],['fest',false],['fest',true]])test(format+(festBell?' notifications':'')+' visible state survives a handoff storm and retries after early failure',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});
  const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
  const start=app.indexOf(' const refresh=useCallback('),end=app.indexOf(' React.useLayoutEffect(()=>{',start);
  const effect=app.indexOf(' useEffect(()=>{\n   const lock=',end),states=[],calls=[];
  const doc=new EventTarget(),win=new EventTarget(),noop=()=>{};doc.hidden=false;doc.getElementById=()=>null;doc.querySelector=()=>null;
  globalThis.document=doc;t.after(()=>{delete globalThis.document;});
  let stop,online=false;
  t.mock.method(globalThis,'fetch',async(_path,options)=>{
    calls.push({...options,path:_path});if(!online)throw Error('offline');
    return {ok:true,status:200,json:()=>new Promise(resolve=>setTimeout(()=>resolve({viewer:{id:'fixture',active_format:format}}),1350))};
  });
  const ctx=vm.createContext({useCallback:fn=>fn,useEffect:fn=>{stop=fn();},pollWhileVisible,requests:refreshRequests(),URLSearchParams,apiWithTimeout,
    region:'kmv',day:'2030-01-01',overview:false,chatPage:!festBell,festBell,Chats:{preload:async()=>{}},materialCardsOnly:true,compactState:true,branch:'',focusedTask:'',alarmDay:'',
    installedApple:()=>true,waitForLaunchNavigation:async()=>{},window:win,document:doc,navigator:{},boundAccount:{current:null},boundFormat:{current:null},
    expectedMember:'',clearWorkspaceView:noop,onUnauthorized:()=>assert.fail('authorized'),cover:noop,reveal:noop,confirmLaunchNavigation:()=>null,
    setToday:noop,cafeDay:noop,hasLaunchDraft:()=>false,setData:fn=>states.push(fn(null)),shareSnapshot:(_a,b)=>b,setFault:noop,
    showSessionCheck:noop,forgetLaunchNavigation:noop,setDialog:noop,setToast:noop,setClientWorkspace:noop});
  vm.runInContext(app.slice(start,end)+app.slice(effect,app.indexOf(' useEffect(()=>{document.title=',effect)),ctx);
  const tick=async ms=>{t.mock.timers.tick(ms);await flush();await flush();};
  await tick(0);await tick(100);win.dispatchEvent(new Event('online'));await tick(0);await tick(750);
  await tick(100);online=true;win.dispatchEvent(new Event('online'));await tick(0);
  assert.equal(calls.length,4);
  for(const call of calls)assert.equal(new URL(call.path,'https://desk.test').searchParams.get('chat'),'1');
  await tick(1100);win.dispatchEvent(new Event('online'));await tick(250);
  assert.equal(states.length,1);assert.equal(states[0].viewer.active_format,format);assert(!calls.at(-1).signal.aborted);
  stop();
});
