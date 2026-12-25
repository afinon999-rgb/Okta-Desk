import test from 'node:test';
import assert from 'node:assert/strict';
import {observeSilentWebUpdates,updateGuard} from '../src/client/web-update.js';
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
test('no update timer runs without a new build, and the 4.1s retry escapes a recurring 15s request poll',async t=>{
  let now=0,id=0,reloads=0;const tasks=new Map();t.mock.method(Date,'now',()=>now);const device=browser();
  device.setTimeout=(fn,delay)=>{const ticket=++id;tasks.set(ticket,{fn,at:now+delay,delay});return ticket;};device.clearTimeout=ticket=>tasks.delete(ticket);
  device.latest=A;const unchanged=observeSilentWebUpdates(device,{safeToReload:()=>true,reload:()=>reloads++});await flush();assert.equal(tasks.size,0);unchanged.stop();
  device.latest=B;const available=observeSilentWebUpdates(device,{safeToReload:()=>now>=15000&&now%15000>=2000,reload:()=>reloads++});await flush();assert.deepEqual([...tasks.values()].map(task=>task.delay),[4100]);
  for(let i=0;i<5;i++){
    const [ticket,next]=[...tasks.entries()].sort((a,b)=>a[1].at-b[1].at)[0];tasks.delete(ticket);now=next.at;await next.fn();await flush();
  }
  assert.equal(now,20500);assert.equal(reloads,1);assert.equal(tasks.size,0);available.stop();
});
