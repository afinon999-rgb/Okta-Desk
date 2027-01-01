import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {watchAndroidPackage} from '../src/client/android-package.js';

const apk = code => ({versionCode:code, versionName:'2.0.'+(code-12), size:1024, sha256:'a'.repeat(64)});
const response = code => ({ok:true, status:200, json:async()=>apk(code)});

async function fixture(t, phase) {
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'], now:1800000000000});
  const device = new EventTarget(), document = new EventTarget();
  document.hidden = true; // Explicit check first, with no background lookup on mount.
  const gate = Promise.withResolvers(), requests = [], writes = [], states = [];
  let reading = false;
  Object.assign(device, {
    document, navigator:{onLine:true,userAgent:'Android'},
    setTimeout, clearTimeout, setInterval, clearInterval,
    localStorage:{
      getItem:()=>String(Date.now()+3600000),
      setItem:(key,value)=>writes.push(['set',key,value]),
      removeItem:key=>writes.push(['remove',key])
    },
    async fetch(_url,{signal}) {
      requests.push(signal);
      if (requests.length>1) return response(22);
      // The first browser operation ignores abort, including after stop().
      if (phase==='headers') return gate.promise;
      return {ok:true,status:200,json(){reading=true;return gate.promise;}};
    }
  });
  const watch = watchAndroidPackage(device,20,'synthetic',s=>states.push(s),'mobile');
  t.after(()=>watch.stop());
  document.hidden = false;
  const first = watch.check();
  await flush();
  assert.equal(requests.length,1);
  assert.equal(reading,phase==='body');
  assert.equal(states.at(-1).checking,true);
  return {watch,requests,writes,states,first,finish:()=>gate.resolve(phase==='headers'?response(21):apk(21))};
}

for (const phase of ['headers','body']) {
  test('APK '+phase+' stuck despite abort: deadline frees manual retry and ignores a late older version',async t=>{
    const {watch,requests,writes,states,first,finish}=await fixture(t,phase);
    t.mock.timers.tick(9999);
    await flush();
    assert.equal(requests[0].aborted,false);
    assert.equal(states.at(-1).checking,true);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(requests[0].aborted,true);
    assert.equal(states.at(-1).checking,false);
    assert.equal(states.at(-1).offered,false);
    assert.equal(states.at(-1).latest,null);
    assert.equal(await Promise.race([first.then(()=>true),flush().then(()=>false)]),true);
    assert.match(states.at(-1).message,/Не удалось|время|повторите/i);
    assert.deepEqual(writes,[]);
    assert.equal(requests.length,1);
    const retry=watch.check();
    await flush();
    assert.equal(requests.length,2);
    assert.equal(states.at(-1).latest.versionCode,22);
    assert.equal(states.at(-1).offered,true);
    assert.equal(states.at(-1).checking,false);
    assert.equal(writes.length,1);
    assert.equal(writes[0][0],'remove');
    assert.match(writes[0][1],/\/22$/);
    const before=structuredClone({writes,states});
    finish();
    await Promise.all([first,retry]);
    await flush();
    assert.deepEqual({writes,states},before);
  });

  test('APK '+phase+' late after stop: no removal of a saved deferral or publication',async t=>{
    const {watch,requests,writes,states,first,finish}=await fixture(t,phase);
    watch.stop();
    assert.equal(requests[0].aborted,true);
    const before=structuredClone(states);
    finish();
    await first;
    await flush();
    t.mock.timers.tick(3600001);
    await flush();
    assert.deepEqual(writes,[]);
    assert.deepEqual(states,before);
    assert.equal(requests.length,1);
  });
}

function background(t,first){
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:1800000000000});
  const device=new EventTarget(), document=new EventTarget(), states=[];
  let calls=0;
  Object.assign(device,{document,navigator:{onLine:true},setTimeout,clearTimeout,setInterval,clearInterval,
    fetch(){return ++calls===1?first():response(22);}});
  const watch=watchAndroidPackage(device,20,'synthetic',s=>states.push(s),'mobile');
  t.after(()=>watch.stop());
  return {watch,device,document,states,calls:()=>calls};
}

test('one automatic metadata retry waits for visible, connected foreground after timeout',async t=>{
  const {watch,device,document,states,calls}=background(t,()=>new Promise(()=>{}));
  t.mock.timers.tick(10000);await flush();
  assert.equal(calls(),1);assert.equal(states.at(-1).offered,false);
  document.hidden=true;device.navigator.onLine=false;
  t.mock.timers.tick(30000);await flush();
  document.hidden=false;document.dispatchEvent(new Event('visibilitychange'));await flush();
  assert.equal(calls(),1);
  device.navigator.onLine=true;
  for(let n=0;n<3;n++)device.dispatchEvent(new Event('online'));
  await flush();
  assert.equal(calls(),2);assert.equal(states.at(-1).latest.versionCode,22);
  device.dispatchEvent(new Event('pageshow'));t.mock.timers.tick(60000);await flush();
  assert.equal(calls(),2);watch.stop();
});

test('a second transport failure cannot start a background retry loop',async t=>{
  const fail=()=>Promise.reject(new TypeError());
  const {device,calls}=background(t,fail);
  let repeats=0;device.fetch=()=>{repeats++;return fail();};
  await flush();t.mock.timers.tick(29999);await flush();assert.equal(repeats,0);
  t.mock.timers.tick(1);await flush();assert.equal(repeats,1);
  for(let n=0;n<5;n++){
    t.mock.timers.tick(60000);device.dispatchEvent(new Event('online'));device.dispatchEvent(new Event('pageshow'));await flush();
  }
  assert.equal(calls(),1);assert.equal(repeats,1);
});

for(const mode of ['stop','manual','invalid','denied']){
  test('no stale automatic APK retry after '+mode,async t=>{
    const {watch,device,calls}=background(t,()=>{
      if(mode==='invalid')return response(-1);
      if(mode==='denied')return {ok:false,status:403};
      throw new TypeError();
    });
    await flush();
    if(mode==='stop')watch.stop();
    if(mode==='manual')await watch.check();
    t.mock.timers.tick(60000);device.dispatchEvent(new Event('online'));await flush();
    assert.equal(calls(),mode==='manual'?2:1);
  });
}

test('182: a working foreground read can release a due metadata retry despite a stale offline hint',async t=>{
  const {device,document,calls,states,watch}=background(t,()=>Promise.reject(new TypeError()));
  await flush();device.navigator.onLine=false;
  const ready=()=>device.dispatchEvent(new Event('desk-read-ready'));
  ready();t.mock.timers.tick(30000);await flush();
  document.hidden=true;ready();await flush();assert.equal(calls(),1);
  document.hidden=false;ready();ready();await flush();ready();await flush();
  assert.equal(calls(),2);assert.equal(states.at(-1).offered,true);
  watch.stop();ready();await flush();assert.equal(calls(),2);
});
