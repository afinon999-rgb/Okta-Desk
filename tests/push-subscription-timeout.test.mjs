import test from 'node:test';
import assert from 'node:assert/strict';
import {enableDevice} from '../src/client/push-subscription.js';

const config={publicKey:'AQID'};
const flush=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
function subscription(name,events){return {toJSON:()=>({endpoint:'https://push.test/'+name,keys:{p256dh:name,auth:name}}),
  unsubscribe:async()=>{events.push('unsubscribe-'+name);return true;}};}

test('hanging enrollment times out, retries successfully and ignores a late subscription after an account switch',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const events=[];
  let resolveLate,attempt=0,current=true,settled=false;
  const late=subscription('late',events),fresh=subscription('fresh',events);
  const reg={pushManager:{getSubscription:async()=>null,subscribe:()=>++attempt===1?new Promise(resolve=>{resolveLate=resolve;}):Promise.resolve(fresh)}};
  const api=async(_,body)=>{events.push(body.subscription.endpoint);return {enabled:true};};
  const pending=enableDevice(reg,config,'mentions',api,()=>current);
  const failure=assert.rejects(pending,{name:'TimeoutError',message:/Браузер.*ещё раз/}).then(()=>{settled=true;});
  await flush();t.mock.timers.tick(19999);await flush();assert.equal(settled,false);assert.deepEqual(events,[]);
  t.mock.timers.tick(1);await failure;
  assert.deepEqual(await enableDevice(reg,config,'mentions',api,()=>current),{enabled:true});
  current=false;resolveLate(late);await flush();
  assert.deepEqual(events,['https://push.test/fresh']);
});

test('the replacement subscribe after 409 is bounded and its late result cannot undo a later choice',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const events=[],old=subscription('old',events),late=subscription('late',events),fresh=subscription('fresh',events);
  let live=old,resolveLate,attempt=0;
  const reg={pushManager:{getSubscription:async()=>live,subscribe:()=>++attempt===1?new Promise(resolve=>{resolveLate=resolve;}):Promise.resolve(fresh)}};
  const api=async(_,body)=>{events.push('bind-'+body.subscription.endpoint);if(body.subscription.endpoint.endsWith('/old'))throw Object.assign(Error('conflict'),{status:409});return {enabled:true};};
  const pending=enableDevice(reg,config,'mentions',api,()=>true);
  const failure=assert.rejects(pending,{name:'TimeoutError'});
  await flush();t.mock.timers.tick(20000);await failure;
  live=null;
  assert.deepEqual(await enableDevice(reg,config,'mentions',api,()=>true),{enabled:true});
  resolveLate(late);await flush();
  assert.deepEqual(events,['bind-https://push.test/old','unsubscribe-old','bind-https://push.test/fresh']);
});

test('browser AbortError is actionable and retry preserves normal success',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const events=[],fresh=subscription('fresh',events);let attempt=0;
  const reg={pushManager:{getSubscription:async()=>null,subscribe:async()=>{if(++attempt===1)throw Object.assign(Error('native failure'),{name:'AbortError'});return fresh;}}};
  const api=async()=>({enabled:true});
  await assert.rejects(enableDevice(reg,config,'mentions',api,()=>true),/Браузер прервал.*ещё раз/);
  assert.deepEqual(await enableDevice(reg,config,'mentions',api,()=>true),{enabled:true});
  t.mock.timers.runAll();assert.deepEqual(events,[]);
});
