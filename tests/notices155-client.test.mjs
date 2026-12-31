import {watchPushReceipt} from '../src/client/section-diagnostics.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import {resetPushContext} from '../src/client/account-device.js';
import {browserDeadline} from '../src/client/browser-deadline.js';
import {enableDevice,matchesPushKey,discardSubscription,notificationWorker} from '../src/client/push-subscription.js';

const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const compiled={};
for(const name of ['mention-push','android-push'])compiled[name]=(await transform(readFileSync(new URL('../src/client/'+name+'.jsx',import.meta.url),'utf8').replace(/^import .*\n/gm,''),{loader:'jsx',format:'cjs',target:'es2022'})).code;
function fixture(t,android=false){
  const hooks=[],effects=[];let index=0,preview=false,account='a';const calls=[],updates=[],held={};
  const win=new EventTarget(),doc=new EventTarget(),worker=new EventTarget();doc.hidden=false;win.PushManager={};win.Notification={permission:'granted'};
  const subscription={toJSON:()=>({endpoint:'https://push.test/synthetic',keys:{p256dh:'synthetic',auth:'synthetic'}})};
  worker.getRegistration=async()=>({active:{},pushManager:{getSubscription:async()=>subscription}});
  const useState=initial=>{const key=index++;if(!(key in hooks))hooks[key]=typeof initial==='function'?initial():initial;return [hooks[key],value=>hooks[key]=typeof value==='function'?value(hooks[key]):value];};
  const useRef=current=>{const key=index++;return hooks[key]??={current};};
  const useEffect=(run,deps)=>{const key=index++,previous=hooks[key];if(!previous||deps.some((dep,i)=>dep!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();hooks[key]={deps,cleanup:run()};});};
  const useCallback=(value,deps)=>{const key=index++,previous=hooks[key];if(!previous||deps.some((dep,i)=>dep!==previous.deps[i]))hooks[key]={deps,value};return hooks[key].value;};
  const bindings={watchPushReceipt,resetPushContext,useState,useRef,useEffect,useCallback,React:{createElement(){}},window:win,document:doc,navigator:{serviceWorker:worker},Notification:win.Notification,
    onAppleMobile:()=>false,fromHomeScreen:()=>true,isDeskAndroid:()=>false,trustedTabCode:()=>false,supportsAndroidPush:()=>true,
    browserDeadline,enableDevice,matchesPushKey,discardSubscription,notificationWorker,refreshNotificationWorker:()=>updates.push('update'),
    rememberPushScope(){},rememberPushChoice(){},androidPushLink:code=>code,localStorage:{getItem(){},setItem(){}},
    api:async(path,body,signal)=>{calls.push({path,body,signal});if(held[path])return held[path].promise;
      if(path==='push/config')return {enabled:true,android:true,publicKey:'AQID'};
      if(body?.mode==='status')return {enabled:true,preview};
      if(body?.mode==='preview')return {enabled:true,preview:body.enabled};
      return {accepted:true};
    }};
  const module={exports:{}};new Function(...Object.keys(bindings),'module','exports',compiled[android?'android-push':'mention-push'])(...Object.values(bindings),module,module.exports);
  const render=()=>{index=0;const state=android?module.exports.useAndroidPush(account+'/brew'):module.exports.useMentionPush({id:account,home_format:'brew',active_format:'brew'});for(const run of effects.splice(0))run();return state;};
  t.after(()=>hooks.forEach(hook=>hook?.cleanup?.()));
  const message=data=>{const e=new Event('message');e.data=data;worker.dispatchEvent(e);};
  render();
  return {calls,held,updates,worker,render,message,win,doc,setPreview:value=>preview=value,setAccount:value=>account=value};
}
for(const android of [false,true])test('settings refresh on return coalesces focus and visibility for '+(android?'Android':'Web/iOS'),async t=>{
  const f=fixture(t,android);await flush();assert.equal(f.render().preview,false);f.setPreview(true);
  const old=Date.now;t.mock.method(Date,'now',()=>old()+2000);const before=f.calls.length;
  f.win.dispatchEvent(new Event('focus'));f.doc.dispatchEvent(new Event('visibilitychange'));await flush();assert.equal(f.render().preview,true);
  assert.equal(f.calls.length-before,2);assert.equal(f.calls.filter(call=>call.body?.mode==='status').length,2);
});
for(const android of [false,true])test('old account status cannot overwrite current settings for '+(android?'Android':'Web/iOS'),async t=>{
  const f=fixture(t,android);await flush();f.render();const gate=deferred();f.held[android?'push/android':'push/device']=gate;
  const old=Date.now;t.mock.method(Date,'now',()=>old()+2000);f.win.dispatchEvent(new Event('focus'));await flush();
  delete f.held[android?'push/android':'push/device'];f.setAccount('b');f.setPreview(false);f.render();await flush();
  gate.resolve({enabled:true,preview:true});await flush();assert.equal(f.render().preview,false);
});
for(const status of [503,410])test('same-id receipt survives HTTP '+status+' and a stale receipt cannot confirm another test',async t=>{
  const f=fixture(t);await flush();const gate=deferred();f.held['push/test']=gate;const pending=f.render().sendTest();await flush();
  const id=f.calls.find(call=>call.path==='push/test').body.id;f.message({kind:'okta-push-test',id});gate.reject(Object.assign(Error('HTTP failure'),{status}));await pending;
  assert.equal(f.render().test,'received');assert.equal(f.render().enabled,true);
  const next=deferred();f.held['push/test']=next;const second=f.render().sendTest();await flush();
  f.message({kind:'okta-push-test',id});assert.equal(f.render().test,'sending');next.reject(Error('response lost'));await second;
  assert.equal(f.render().test,'unconfirmed');
});
test('late same-id receipt after HTTP 503 confirms the test without another POST',async t=>{
  const f=fixture(t);await flush();f.held['push/test']=deferred();const pending=f.render().sendTest();await flush();
  const request=f.calls.find(call=>call.path==='push/test');f.held['push/test'].reject(Object.assign(Error('HTTP failure'),{status:503}));await pending;
  assert.equal(f.render().test,'unconfirmed');f.message({kind:'okta-push-test',id:request.body.id});assert.equal(f.render().test,'received');assert.equal(f.render().error,'');
  assert.equal(f.calls.filter(call=>call.path==='push/test').length,1);
});

for(const android of [false,true])test('failed settings refresh keeps the last choice and marks preview unknown for '+(android?'Android':'Web/iOS'),async t=>{
  const f=fixture(t,android);await flush();assert.equal(f.render().preview,false);assert.equal(f.render().previewKnown,true);
  const gate=deferred();f.held[android?'push/android':'push/device']=gate;
  const old=Date.now;t.mock.method(Date,'now',()=>old()+2000);f.win.dispatchEvent(new Event('focus'));await flush();gate.reject(Error('offline'));await flush();
  assert.equal(f.render().preview,false);assert.equal(f.render().previewKnown,false);assert.match(f.render().error,/offline/);
});

test('late test confirmation clears its own error and preserves a newer settings failure',async t=>{
  const f=fixture(t);await flush();f.held['push/test']=deferred();const pending=f.render().sendTest();await flush();
  const request=f.calls.find(call=>call.path==='push/test');f.held['push/test'].reject(Error('Не удалось завершить проверку. Результат не подтверждён.'));await pending;
  const settings=deferred();f.held['push/device']=settings;const old=Date.now;t.mock.method(Date,'now',()=>old()+2000);
  f.win.dispatchEvent(new Event('focus'));await flush();settings.reject(Error('Не удалось завершить проверку. Результат не подтверждён.'));await flush();
  f.message({kind:'okta-push-test',id:request.body.id});assert.equal(f.render().test,'received');assert.equal(f.render().error,'Не удалось завершить проверку. Результат не подтверждён.');
});

for(const phase of ['registration','subscription'])test('optional Web failure does not block Android status or pairing '+phase,async t=>{
 const f=fixture(t,true);await flush();
 f.worker.getRegistration=async()=>{if(phase==='registration')throw Error('unavailable');return {pushManager:{getSubscription:async()=>{throw Error('unavailable');}}};};
 const old=Date.now;t.mock.method(Date,'now',()=>old()+2000);f.win.dispatchEvent(new Event('focus'));await flush();
 assert.equal(f.render().available,true);assert.equal(f.render().enabled,true);
 await f.render().change('pair');assert.equal(f.calls.at(-1).body.mode,'pair');assert.equal(f.calls.at(-1).body.subscription,undefined);
});

test('revoking browser previews clears pending deliveries on the active registration',async t=>{
  const f=fixture(t),sent=[];await flush();
  const registration=await f.worker.getRegistration();
  registration.active.postMessage=data=>sent.push(data.kind);
  f.worker.getRegistration=async()=>registration;
  await f.render().togglePreview();assert.equal(f.render().preview,true);assert.deepEqual(sent,[]);
  const pending=deferred();f.held['push/device']=pending;
  const disabling=f.render().togglePreview();await flush();
  assert.deepEqual(sent,['okta-push-reset']);
  pending.resolve({enabled:true,preview:false});await disabling;
  assert.equal(f.render().preview,false);assert.deepEqual(sent,['okta-push-reset','okta-push-reset']);
});
