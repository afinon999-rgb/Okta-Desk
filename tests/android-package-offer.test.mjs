import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {watchAndroidPackage} from '../src/client/android-package.js';
test('the previous Mobile fixture is the real signed 2.0.0 build 12',async()=>{
 const archive=JSON.parse(await readFile(new URL('../android/archive.json',import.meta.url),'utf8'));
 const previous=archive.find(item=>item.versionName==='2.0.0');
 assert.equal(previous.versionCode,12);assert.equal(previous.packageName,'ru.oktabrew.desk.mobile');
 const bytes=await readFile(new URL('../android/artifacts/'+previous.file,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),previous.sha256);
});
const release={versionCode:14,versionName:'2.0.2',sha256:'a'.repeat(64),size:100};
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function device(store=new Map()){
 const events=new EventTarget(),doc=new EventTarget();doc.hidden=false;
 return {document:doc,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},setTimeout,clearTimeout,setInterval,clearInterval,
 addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events),fetch:async()=>({ok:true,json:async()=>({...release})})};
}
test('Mobile 12 offers 14, defers only this user/version for 24 hours and manual checks restore the offer',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:1000000});
 const store=new Map(),d=device(store),states=[];
 const watch=watchAndroidPackage(d,12,'one',s=>states.push(s),'mobile');await flush();assert(states.at(-1).offered);
 watch.defer();assert.equal(states.at(-1).offered,false);watch.stop();
 const resumed=watchAndroidPackage(d,12,'one',s=>states.push(s),'mobile');await flush();assert.equal(states.at(-1).offered,false);
 await resumed.check();assert(states.at(-1).offered);resumed.defer();resumed.stop();
 const nextUser=watchAndroidPackage(d,12,'two',s=>states.push(s),'mobile');await flush();assert(states.at(-1).offered);nextUser.stop();
 d.fetch=async()=>({ok:true,json:async()=>({...release,versionCode:15,versionName:'2.0.3'})});
 const newer=watchAndroidPackage(d,12,'one',s=>states.push(s),'mobile');await flush();assert(states.at(-1).offered);newer.stop();
 d.fetch=async()=>({ok:true,json:async()=>release});
 t.mock.timers.tick(24*3600000+1);
 const expired=watchAndroidPackage(d,12,'one',s=>states.push(s),'mobile');await flush();assert(states.at(-1).offered);expired.stop();
});
test('current Mobile, wrong package, failed checks and late results do not produce an update',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const d=device(),states=[];
 let watch=watchAndroidPackage(d,14,'one',s=>states.push(s),'mobile');await flush();assert.equal(states.at(-1).offered,false);watch.stop();
 d.fetch=async()=>({ok:true,json:async()=>({...release,packageName:'other.package'})});
 watch=watchAndroidPackage(d,12,'one',s=>states.push(s),'mobile');await flush();assert.equal(states.at(-1).offered,false);watch.stop();
 d.fetch=async()=>({ok:false});watch=watchAndroidPackage(d,12,'one',s=>states.push(s),'mobile');await flush();await watch.check();assert.match(states.at(-1).message,/Не удалось/);assert.equal(states.at(-1).offered,false);watch.stop();
 let resolve;d.fetch=()=>new Promise(r=>{resolve=r;});watch=watchAndroidPackage(d,12,'one',s=>states.push(s),'mobile');await flush();watch.stop();const count=states.length;
 resolve({ok:true,json:async()=>release});await flush();assert.equal(states.length,count);
});

test('Mobile 15+ rejects malformed installer metadata and allows the prior endpoint without packageName',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const d=device(),states=[],current={versionCode:20,versionName:'2.0.8',sha256:'a'.repeat(64),size:100};
 for(const item of [{...current,size:'100'},{...current,size:25*1024*1024},{...current,packageName:'ru.oktabrew.desk'},{...current,versionName:208},{...current,file:'other.apk'}]){
  d.fetch=async()=>({ok:true,json:async()=>item});
  const watch=watchAndroidPackage(d,19,'one',state=>states.push(state),'mobile');
  await flush();await watch.check();
  assert.equal(states.at(-1).offered,false);assert.equal(states.at(-1).latest,null);
  assert.match(states.at(-1).message,/Не удалось проверить APK/);watch.stop();
 }
 d.fetch=async()=>({ok:true,json:async()=>current});
 const watch=watchAndroidPackage(d,19,'one',state=>states.push(state),'mobile');
 await flush();assert.equal(states.at(-1).offered,true);watch.stop();
});
