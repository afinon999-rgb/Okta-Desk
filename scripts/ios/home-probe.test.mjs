// Unit checks for the temporary, read-only browser observer. No browser required.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('./chat-route-probe.js',import.meta.url),'utf8');
function probe({port='4866',standalone=false}={}){
 const events=new Map(),reports=[];
 const doc={hidden:false,getElementById:id=>id==='session-check'?{hidden:true}:{hidden:false},
  querySelector:q=>q==='.board-grid'?{}:null,
  addEventListener:(type,fn,options)=>{assert.equal(options?.passive??true,true);events.set(type,fn);}};
 const navigator=Object.freeze({standalone});
 const location=Object.freeze({port,hash:'',search:''});
 vm.runInNewContext(source,{document:doc,navigator,location,crypto:{randomUUID:()=> 'synthetic-document'},
  Date,matchMedia:()=>({matches:standalone}),setInterval:fn=>events.set('interval',fn),
  addEventListener:(type,fn)=>events.set(type,fn),
  fetch:async(url,request)=>{assert.equal(url,'/__qa_home/report');reports.push(JSON.parse(request.body));}});
 return {events,reports};
}
test('observer reports actual Safari/standalone state without writing browser properties or application DOM',()=>{
 for(const standalone of [true,false]){
  const f=probe({standalone});assert.equal(f.reports[0].standalone,standalone);
  assert.equal(f.reports[0].displayStandalone,standalone);assert.equal(f.reports[0].ready,true);
  assert.equal(f.reports[0].inputs.length,0);
  f.events.get('interval')();assert.equal(f.reports[1].sequence,2);
 }
});
test('first trusted input and resulting click are recorded passively, without generating input',()=>{
 const f=probe();const target={closest:()=>({matches:selector=>selector==='.mobile-nav button',textContent:'Чат'})};
 f.events.get('touchstart')({target,isTrusted:true});f.events.get('click')({target,isTrusted:false});
 assert.deepEqual(f.reports.at(-1).inputs,[
  {type:'touchstart',control:'chat',trusted:true},{type:'click',control:'chat',trusted:false}
 ]);
});
test('observer is inactive on the registration/warm-up origin and caps diagnostic history',()=>{
 assert.equal(probe({port:'4865'}).reports.length,0);
 const f=probe();for(let i=0;i<60;i++)f.events.get('mousedown')({target:{},isTrusted:true});
 assert.equal(f.reports.at(-1).inputs.length,40);
});

import {parseNativeHosts,nativeHosts} from './native-hosts.mjs';
test('native foreground candidates come only from observed UIKit labels or webapp entries',()=>{
 assert.deepEqual(parseNativeHosts(`
  42 0 UIKitApplication:com.apple.mobilesafari[abc][rb]
  67 0 UIKitApplication:com.apple.webapp.synthetic[def][rb]
  67 0 UIKitApplication:com.apple.webapp.synthetic[def][rb]
  "com.apple.webapp.secondary" = {
  0 0 unrelated.local.service
 `),['com.apple.mobilesafari','com.apple.webapp.synthetic','com.apple.webapp.secondary']);
 assert.deepEqual(parseNativeHosts('no launched app labels'),[]);
});
test('invalid simulator identifiers cannot reach the diagnostic CLI',async()=>{
 assert.deepEqual(await nativeHosts(undefined),[]);
 assert.deepEqual(await nativeHosts('untrusted; shell input'),[]);
});
