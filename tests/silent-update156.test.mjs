import test from 'node:test';
import assert from 'node:assert/strict';
import {observeSilentWebUpdates,observeWebUpdates,updateGuard} from '../src/client/web-update.js';
import {watchExpenseDraftStore,hasExpenseDraft,clearSentExpenseDraft} from '../src/client/expense-drafts.js';
import {api,webRequestPending} from '../src/client/api.js';
const A='a'.repeat(64),B='b'.repeat(64),C='c'.repeat(64),flush=()=>new Promise(resolve=>setImmediate(resolve));
function browser(){
  const values=new Map(),storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const doc=Object.assign(new EventTarget(),{visibilityState:'visible',querySelector:()=>({content:A})});
  const device=Object.assign(new EventTarget(),{document:doc,navigator:{onLine:true},localStorage:storage,sessionStorage:storage,setTimeout,clearTimeout,setInterval:()=>1,clearInterval(){},latest:B,calls:0,
    async fetch(){device.calls++;return {ok:true,json:async()=>({build:device.latest})};}});return device;
}
test('quiet update checks safety before and after the descriptor round trip and records a permanent per-build loop guard',async t=>{
  let now=1000000;t.mock.method(Date,'now',()=>now);const device=browser();let safe=false,reloads=0;
  const first=observeSilentWebUpdates(device,{safeToReload:()=>safe,reload:()=>reloads++});await flush();assert.equal(await first.attempt(),false);assert.equal(reloads,0);
  safe=true;const original=device.fetch;let resolve;device.fetch=()=>new Promise(done=>resolve=done);
  const pending=first.attempt();safe=false;resolve({ok:true,json:async()=>({build:B})});assert.equal(await pending,false);assert.equal(reloads,0);
  safe=true;device.fetch=original;assert.equal(await first.attempt(),true);assert.equal(reloads,1);first.stop();
  now+=86400000;const stale=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});await flush();assert.equal(await stale.attempt(),false);assert.equal(reloads,1);stale.stop();
  device.latest=C;const next=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});await flush();assert.equal(await next.attempt(),true);assert.equal(reloads,2);next.stop();
  device.latest=B;const rollback=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});await flush();
  assert.equal(await rollback.attempt(),false);assert.equal(reloads,2);rollback.stop();
});
test('quiet update never reloads offline, hidden or when its loop marker cannot be stored',async()=>{
  const device=browser();let reloads=0;const tracker=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});await flush();
  device.navigator.onLine=false;assert.equal(await tracker.attempt(),false);device.navigator.onLine=true;
  device.document.visibilityState='hidden';assert.equal(await tracker.attempt(),false);device.document.visibilityState='visible';
  device.sessionStorage={getItem:()=>null,setItem(){throw Error('storage denied');}};assert.equal(await tracker.attempt(),false);assert.equal(reloads,0);tracker.stop();
});
test('update guard protects recent input, cleared but unfinished fields, focus, busy state and dialogs',t=>{
  let now=1000;t.mock.method(Date,'now',()=>now);const doc=new EventTarget();let overlay=false,fields=[];
  doc.querySelector=()=>overlay?{}:null;doc.querySelectorAll=()=>fields;
  const guard=updateGuard(doc);assert.equal(guard.activeRecently(),true);now+=15000;assert.equal(guard.activeRecently(),false);
  doc.dispatchEvent(new Event('pointerdown'));assert.equal(guard.activeRecently(),true);
  const field={form:{},type:'text',value:'',matches:()=>false};fields=[field];assert.equal(guard.editing(),false);
  const input=new Event('input');Object.defineProperty(input,'target',{value:field});doc.dispatchEvent(input);assert.equal(guard.editing(),true);
  fields=[];doc.activeElement={matches:()=>true};assert.equal(guard.editing(),true);doc.activeElement=null;
  overlay=true;assert.equal(guard.editing(),true);guard.stop();
});
test('expense drafts in another wallet block a quiet reload until their own confirmed save or unmount',()=>{
  const store=new Map(),stop=watchExpenseDraftStore(store);assert.equal(hasExpenseDraft(),false);store.set('other-wallet','Сохранить расход');assert.equal(hasExpenseDraft(),true);
  clearSentExpenseDraft(store,'other-wallet','old text');assert.equal(hasExpenseDraft(),true);clearSentExpenseDraft(store,'other-wallet','Сохранить расход');assert.equal(hasExpenseDraft(),false);
  store.set('draft','current');stop();assert.equal(hasExpenseDraft(),false);
});
test('pending API responses and writes stay guarded through body consumption and failure',async t=>{
  let finish;t.mock.method(globalThis,'fetch',async()=>({ok:true,status:200,json:()=>new Promise(resolve=>finish=resolve)}));
  const pending=api('synthetic-read');await flush();assert.equal(webRequestPending(),true);finish({ok:true});await pending;assert.equal(webRequestPending(),false);
  t.mock.method(globalThis,'fetch',async()=>({ok:false,status:503,json:async()=>({error:'Synthetic failure'})}));
  await assert.rejects(api('synthetic-write',{value:1}));assert.equal(webRequestPending(),false);
});
function clock(t){
  let now=0,id=0;
  const device=browser(),tasks=new Map();
  t.mock.method(Date,'now',()=>now);
  device.setTimeout=(fn,delay)=>{tasks.set(++id,{fn,at:now+delay});return id;};
  device.clearTimeout=key=>tasks.delete(key);
  async function advance(ms){
    const end=now+ms;
    await flush();
    for(let i=0;i<100;i++){
      const next=[...tasks.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next||next[1].at>end){now=end;return;}
      tasks.delete(next[0]);now=next[1].at;next[1].fn();await flush();
    }
    assert.fail('Unexpected timer loop');
  }
  return {device,advance,due:()=>[...tasks.values()].map(item=>item.at).sort((a,b)=>a-b)};
}
test('only the descriptor poll runs without a new build, and the 4.1s retry escapes a recurring 15s request poll',async t=>{
  const {device,advance,due}=clock(t);let reloads=0;
  device.latest=A;
  const unchanged=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});
  await flush();assert.deepEqual(due(),[90000]);unchanged.stop();assert.deepEqual(due(),[]);
  device.latest=B;
  const available=observeSilentWebUpdates(device,{safeToReload:()=>Date.now()>=15000&&Date.now()%15000>=2000,reload:()=>reloads++});
  await flush();assert.deepEqual(due(),[4100,90000]);
  await advance(20499);assert.equal(reloads,0);
  await advance(1);assert.equal(reloads,1);available.stop();assert.deepEqual(due(),[]);
});
test('a permanently visible tab discovers a future release, but waits for input and 15 seconds of rest',async t=>{
  const {device,advance,due}=clock(t),doc=device.document;
  const field={tagName:'TEXTAREA',value:'Не отправлено',matches:()=>false};
  device.latest=A;doc.querySelector=selector=>selector.startsWith('meta')?{content:A}:null;
  doc.querySelectorAll=()=>[field];
  const guard=updateGuard(doc);let reloads=0;
  const tracker=observeSilentWebUpdates(device,{safeToReload:()=>!guard.activeRecently()&&!guard.editing(),reload:()=>reloads++});
  await advance(179999);assert.equal(device.calls,2);
  device.latest=B;await advance(1);assert.equal(device.calls,3);
  await advance(20500);assert.equal(field.value,'Не отправлено');assert.equal(reloads,0);assert.equal(device.calls,3);
  field.value='';doc.dispatchEvent(new Event('input'));
  await advance(14999);assert.equal(reloads,0);
  await advance(1401);assert.equal(reloads,1);assert.equal(device.calls,4);
  tracker.stop();guard.stop();assert.deepEqual(due(),[]);
});
test('slow descriptors and repeated wake events do not drift, overlap, or poll while hidden or offline',async t=>{
  const {device,advance,due}=clock(t),doc=device.document;
  const starts=[];
  device.fetch=()=>new Promise(resolve=>{
    starts.push(Date.now());device.setTimeout(()=>resolve({ok:true,json:async()=>({build:A})}),4000);
  });
  const updates=observeWebUpdates(device,()=>assert.fail('unchanged'));
  for(let i=0;i<19;i++){
    await advance(10000);device.dispatchEvent(new Event('focus'));device.dispatchEvent(new Event('pageshow'));
  }
  assert.deepEqual(starts,[0,90000,180000]);
  doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));
  await advance(180000);assert.deepEqual(due(),[]);assert.equal(starts.length,3);
  doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));
  await advance(20000);assert.equal(starts.length,4);
  device.navigator.onLine=false;device.dispatchEvent(new Event('offline'));
  await advance(90000);assert.equal(starts.length,4);assert.deepEqual(due(),[]);
  device.navigator.onLine=true;device.dispatchEvent(new Event('online'));
  for(let i=0;i<14;i++){
    device.dispatchEvent(new Event('online'));device.dispatchEvent(new Event('desk-section-load-error'));await advance(1000);
  }
  assert.equal(starts.length,5);
  await advance(1000);device.dispatchEvent(new Event('desk-section-load-error'));assert.equal(starts.length,6);
  updates.stop();await advance(180000);device.dispatchEvent(new Event('online'));assert.equal(starts.length,6);assert.deepEqual(due(),[]);
});
test('hung response body, invalid confirmation and late replies cannot cause a reload or repeated 4.1s requests',async t=>{
  const {device,advance,due}=clock(t);let complete,reloads=0,signal;
  const original=device.fetch;
  device.fetch=async(_,options)=>{
    signal=options.signal;device.calls++;return {ok:true,json:()=>new Promise(resolve=>complete=resolve)};
  };
  const tracker=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});
  await advance(5000);assert(signal.aborted);assert.deepEqual(due(),[90000]);
  complete({build:B});await advance(84999);assert.equal(device.calls,1);assert.equal(reloads,0);
  device.fetch=original;device.latest=B;await advance(1);
  device.latest='bad';await advance(4100);assert.equal(device.calls,3);assert.equal(reloads,0);
  await advance(89000);assert.equal(device.calls,3);
  device.latest=B;await advance(1000);device.latest=C;await advance(4100);assert.equal(reloads,0);
  await advance(4100);assert.equal(reloads,1);
  tracker.stop();assert.deepEqual(due(),[]);
});
test('a late confirmation cannot reload after disconnection, backgrounding or unmount',async t=>{
  const {device,advance,due}=clock(t),doc=device.document;
  const original=device.fetch;let reloads=0;
  for(const reason of ['offline','hidden','stop']){
    const tracker=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});
    await flush();
    let reply;
    device.fetch=()=>new Promise(resolve=>reply=resolve);
    const attempt=tracker.attempt();
    if(reason==='offline')device.navigator.onLine=false;
    if(reason==='hidden'){doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));}
    if(reason==='stop')tracker.stop();
    reply({ok:true,json:async()=>({build:B})});
    assert.equal(await attempt,false);assert.equal(reloads,0);
    tracker.stop();await advance(91000);assert.deepEqual(due(),[]);
    doc.visibilityState='visible';device.navigator.onLine=true;device.fetch=original;
  }
});
test('hidden and offline tabs cancel the quiet retry as well as the poll, even during final confirmation',async t=>{
  const {device,advance,due}=clock(t),doc=device.document,original=device.fetch;
  for(const reason of ['hidden','offline']){
    let reloads=0,reply;
    device.sessionStorage=browser().sessionStorage;
    const tracker=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});
    await flush();device.fetch=()=>new Promise(resolve=>reply=resolve);
    await advance(4100);
    if(reason==='hidden'){doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));}
    else{device.navigator.onLine=false;device.dispatchEvent(new Event('offline'));}
    reply({ok:true,json:async()=>({build:B})});await flush();
    assert.deepEqual(due(),[]);assert.equal(reloads,0);
    await advance(100000);device.fetch=original;
    if(reason==='hidden'){doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));}
    else{device.navigator.onLine=true;device.dispatchEvent(new Event('online'));}
    await advance(4100);assert.equal(reloads,1);tracker.stop();assert.deepEqual(due(),[]);
  }
});
test('a temporary storage failure retries only after a poll, including a committed but unreadable marker',async t=>{
  const {device,advance}=clock(t);
  for(const failure of ['read','write','readback']){
    const saved=browser().sessionStorage;let blocked=true,wrote=false,reloads=0;
    let lookups=0;
    device.fetch=async()=>{
      if(++lookups===2)await new Promise(resolve=>device.setTimeout(resolve,300));
      return {ok:true,json:async()=>({build:B})};
    };
    device.sessionStorage={
      setItem(key,value){if(blocked&&failure==='write')throw Error('denied');saved.setItem(key,value);wrote=true;},
      getItem(key){if(blocked&&(failure==='read'||failure==='readback'&&wrote))throw Error('denied');return saved.getItem(key);}
    };
    const options={safeToReload:()=>true,reload:()=>reloads++};
    const tracker=observeSilentWebUpdates(device,options);
    await advance(5000);assert.equal(wrote,failure==='readback');assert.equal(reloads,0);
    blocked=false;await advance(80000);assert.equal(reloads,0);
    await advance(20000);assert.equal(reloads,1);tracker.stop();
    const stale=observeSilentWebUpdates(device,options);
    await advance(105000);assert.equal(reloads,1);stale.stop();
  }
});
test('only confirmed chat inputs stop blocking quiet reloads, while launch and native guards remain conservative',()=>{
  const doc=new EventTarget(),form={matches:s=>s.includes('form.composer')};
  const text={tagName:'TEXTAREA',form,value:'черновик',matches:()=>false};
  const file={form,type:'file',files:[{}],matches:()=>false};
  const media={paused:true,ended:false};
  form.querySelectorAll=()=>[text,file];
  doc.querySelectorAll=s=>s==='audio,video'?[media]:[text,file];
  let playing=false;
  doc.querySelector=s=>s==='[data-web-update-sensitive]'&&playing;
  const guard=updateGuard(doc,{quiet:true}),launch=updateGuard(doc),apk=updateGuard(doc,{includeDialogs:false});
  function dispatch(type,target){const e=new Event(type);Object.defineProperty(e,'target',{value:target});doc.dispatchEvent(e);}
  dispatch('input',text);dispatch('change',file);text.value='';file.files=[];
  assert(guard.editing());dispatch('desk-composer-sent',{matches:()=>false});assert(guard.editing());
  dispatch('desk-composer-sent',form);assert(!guard.editing());assert(launch.editing());assert(apk.editing());
  text.value='новый';assert(guard.editing());text.value='';file.files=[{}];assert(guard.editing());file.files=[];
  doc.activeElement={matches:()=>true};assert(guard.editing());doc.activeElement=null;
  playing=true;assert(guard.editing());playing=false;
  media.paused=false;assert(guard.editing());media.ended=true;assert(!guard.editing());
  dispatch('input',text);assert(guard.editing());
  guard.stop();launch.stop();apk.stop();
});

test('182: a recovered session accelerates one failed descriptor without a retry loop or losing input',async t=>{
  const {device,advance}=clock(t);
  let broken=true,editing=true,reloads=0;
  const success=device.fetch;
  device.fetch=async()=>{if(broken){device.calls++;throw new TypeError();}return success();};
  const tracker=observeSilentWebUpdates(device,{safeToReload:()=>!editing,reload:()=>reloads++});
  const ready=()=>device.dispatchEvent(new Event('desk-read-ready'));
  await advance(14999);ready();await flush();assert.equal(device.calls,1);
  await advance(1);ready();ready();await flush();assert.equal(device.calls,2);
  broken=false;
  for(let i=0;i<5;i++){await advance(16000);ready();await flush();}
  assert.equal(device.calls,2);assert.equal(reloads,0);
  await advance(15000);assert.equal(device.calls,3);assert.equal(reloads,0);
  editing=false;await advance(4100);assert.equal(device.calls,4);assert.equal(reloads,1);
  tracker.stop();
});
test('182: a persisted page rechecks its version without accepting a stale candidate',async t=>{
  const {device,advance}=clock(t);
  let reloads=0;device.latest=A;
  const tracker=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});
  await advance(16000);device.latest=B;
  const resume=()=>device.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  resume();resume();await flush();assert.equal(device.calls,2);
  device.latest=C;await advance(4100);assert.equal(reloads,0);
  await advance(4100);assert.equal(reloads,1);
  tracker.stop();
});

test('182: a new read after the evidence expires still releases a due version recheck',async t=>{
  const {device,advance}=clock(t);
  device.navigator.onLine=false;
  const success=device.fetch;
  device.fetch=async()=>{if(!device.calls){device.calls++;throw new TypeError();}return success();};
  let reloads=0;
  const tracker=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});
  const ready=()=>device.dispatchEvent(new Event('desk-read-ready'));
  ready();await flush();assert.equal(device.calls,1);
  await advance(16000);ready();await flush();assert.equal(device.calls,2);
  await advance(4100);assert.equal(reloads,1);
  tracker.stop();
});

test('182: missing or invalid shell version disables quiet update and its recovery path',async()=>{
  for(const meta of [null,{content:'bad'}]){
    const device=browser();device.document.querySelector=()=>meta;
    let read;
    device.addEventListener=(name,fn)=>{if(name==='desk-read-ready')read=fn;};
    const track=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>assert.fail()});
    for(const hint of [true,false]){device.navigator.onLine=hint;read?.();await flush();}
    assert.equal(device.calls,0);track.stop();
  }
});
