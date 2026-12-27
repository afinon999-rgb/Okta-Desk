import test from 'node:test';
import assert from 'node:assert/strict';
import {observeWebUpdates,updateGuard} from '../src/client/web-update.js';
import {draftKey,editDraft,forgetDrafts,hasPendingDraftFile} from '../src/client/drafts.js';

const A='a'.repeat(64),B='b'.repeat(64),C='c'.repeat(64);
const storage=()=>{
  const values=new Map();
  return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
};
const finish=()=>new Promise(resolve=>setImmediate(resolve));
const packet=build=>({ok:true,json:async()=>({build})});
function browser(current=A,saved={},standalone=true){
  const doc=Object.assign(new EventTarget(),{visibilityState:'visible',querySelector:()=>({content:current})});
  const device=Object.assign(new EventTarget(),{
    document:doc,navigator:{onLine:true,standalone},setTimeout,clearTimeout,localStorage:saved.localStorage||storage(),
    sessionStorage:saved.sessionStorage||storage(),latest:current,calls:[],async fetch(url,opts){device.calls.push({url,opts});return packet(device.latest);}
  });
  return device;
}
function attach(device){
  const views=[];
  return {views,updates:observeWebUpdates(device,view=>views.push(view))};
}

test('wake burst shares a single public no-store lookup, including on iOS Home Screen',async()=>{
  const device=browser();
  let reply,count=0,options;
  device.fetch=async(url,opts)=>{assert.equal(url,'/desk-version.json');count++;options=opts;return new Promise(r=>reply=r);};
  const {views,updates}=attach(device);
  for(const event of ['focus','pageshow','online'])device.dispatchEvent(new Event(event));
  device.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(count,1);
  assert.equal(options.cache,'no-store');assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');
  reply(packet(A));await finish();
  device.dispatchEvent(new Event('online'));assert.equal(count,1);
  assert.deepEqual(views,[]);
  updates.stop();
  device.dispatchEvent(new Event('focus'));assert.equal(count,1);
});

test('invalid build IDs, offline startup and failed lookup do not claim an update',async t=>{
  let now=0;t.mock.method(Date,'now',()=>now);
  const missing=browser('local');attach(missing).updates.stop();assert.equal(missing.calls.length,0);
  const device=browser();
  device.navigator.onLine=false;
  const {views,updates}=attach(device);
  assert.equal(device.calls.length,0);
  device.navigator.onLine=true;device.latest='not-a-build';device.dispatchEvent(new Event('online'));await finish();
  assert.deepEqual(views,[]);
  device.latest=B;device.dispatchEvent(new Event('online'));await finish();
  assert.equal(device.calls.length,1);assert.deepEqual(views,[]);
  now+=15000;device.dispatchEvent(new Event('online'));await finish();
  assert.deepEqual(views,[{kind:'available',build:B}]);
  updates.stop();
});

test('first install is silent, a changed running build is confirmed once across app launches',async()=>{
  const old=browser(),first=attach(old);await finish();first.updates.stop();assert.deepEqual(first.views,[]);
  const newer=browser(B,old),second=attach(newer);await finish();
  assert.deepEqual(second.views,[{kind:'updated',build:B}]);
  await second.updates.check(true);second.updates.stop();
  assert.equal(second.views.length,1);
  const clean=attach(browser(B,old,false));await finish();clean.updates.stop();assert.deepEqual(clean.views,[]);
  const stale=browser(A,old);stale.latest=B;
  const {views,updates}=attach(stale);await finish();assert.deepEqual(views,[{kind:'available',build:B}]);updates.stop();
  const latest=attach(browser(B,old));await finish();latest.updates.stop();assert.deepEqual(latest.views,[]);
});

test('later expires on a foreground check; another release is eligible immediately',async t=>{
  let now=1_000_000;
  t.mock.method(Date,'now',()=>now);
  const device=browser();device.latest=B;
  const first=attach(device);await finish();first.updates.dismiss();first.updates.stop();
  const reopened=attach(device);await finish();assert.deepEqual(reopened.views,[]);
  now+=4*60*60*1000-1;
  device.dispatchEvent(new Event('pageshow'));await finish();assert.deepEqual(reopened.views,[]);
  now+=90001;device.document.dispatchEvent(new Event('visibilitychange'));await finish();
  assert.deepEqual(reopened.views,[{kind:'available',build:B}]);
  reopened.updates.dismiss();device.latest=C;await reopened.updates.check(true);
  assert.deepEqual(reopened.views.at(-1),{kind:'available',build:C});
  reopened.updates.stop();
});

test('manual reload protects work, rechecks before navigation and prevents stale-shell loops while allowing later retry',async t=>{
  let now=1_000_000,allowed=true,reloads=0;
  t.mock.method(Date,'now',()=>now);
  const device=browser();device.latest=B;
  const first=attach(device);await finish();
  assert.equal(await first.updates.accept(B,()=>false,()=>reloads++),false);assert.equal(device.calls.length,1);
  const lookup=device.fetch;
  let finishRequest;
  device.fetch=()=>new Promise(r=>finishRequest=r);
  const pending=first.updates.accept(B,()=>allowed,()=>reloads++);
  allowed=false;finishRequest(packet(B));assert.equal(await pending,false);assert.equal(reloads,0);
  device.fetch=lookup;
  assert.equal(await first.updates.accept(B,()=>true,()=>reloads++),true);assert.equal(reloads,1);first.updates.stop();
  const stale=attach(device);await finish();assert.deepEqual(stale.views,[]);
  now+=15*60*1000;
  device.dispatchEvent(new Event('focus'));await finish();assert.deepEqual(stale.views,[{kind:'available',build:B}]);
  device.latest=A;
  assert.equal(await stale.updates.accept(B,()=>true,()=>reloads++),false);
  assert.equal(stale.views.at(-1),null);assert.equal(reloads,1);stale.updates.stop();
});

test('hiding while the launch check is in flight defers display until foreground; no background reload',async()=>{
  const device=browser();
  const fetch=device.fetch;
  let resolve;
  device.fetch=()=>new Promise(r=>resolve=r);
  const {updates,views}=attach(device);
  device.document.visibilityState='hidden';resolve(packet(B));await finish();assert.deepEqual(views,[]);
  device.latest=B;device.fetch=fetch;device.document.visibilityState='visible';
  device.document.dispatchEvent(new Event('visibilitychange'));await finish();
  assert.deepEqual(views,[{kind:'available',build:B}]);
  device.document.visibilityState='hidden';
  assert.equal(await updates.accept(B,()=>true,()=>assert.fail('hidden reload')),false);updates.stop();
});

test('a token, open form, in-memory chat attachment or unsent text prevents refreshing',()=>{
  const doc=new EventTarget();
  let sensitive=false,fields=[];
  doc.querySelector=()=>sensitive?{}:null;doc.querySelectorAll=()=>fields;
  const guard=updateGuard(doc);
  assert.equal(guard.editing(),false);
  sensitive=true;assert.equal(guard.editing(),true);sensitive=false;
  fields=[{type:'password',value:'new password',matches:()=>false}];assert.equal(guard.editing(),true);
  fields=[{tagName:'TEXTAREA',value:'Написал коллеге',matches:()=>false}];assert.equal(guard.editing(),true);
  fields=[{files:[{}],matches:()=>false}];assert.equal(guard.editing(),true);
  fields=[{tagName:'TEXTAREA',value:'',matches:()=>false}];assert.equal(guard.editing(),false);
  const key=draftKey('test-member','topic');
  editDraft(key,{file:{name:'receipt.jpg',size:1,lastModified:1}});
  assert.equal(hasPendingDraftFile(),true);
  forgetDrafts('test-member',{sessionStorage:{length:0}});assert.equal(hasPendingDraftFile(),false);
  guard.stop();
});
