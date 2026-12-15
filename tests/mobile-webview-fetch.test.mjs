import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../android/mobile/MobileWebRelease.java',import.meta.url),'utf8');
const expression=source.split('String script=')[1].split(';\n',1)[0];
const script=[...expression.matchAll(/"(?:[^"\\]|\\.)*"|\bkey\b/g)].map(([token])=>token==='key'?'syntheticSlot':JSON.parse(token)).join('');
const body={versionCode:16,versionName:'2.0.4',sha256:'a'.repeat(64),size:100,unwanted:'must not cross'};
const origin='https://localhost:8443';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function run(changes={},payload=body){
 const window={},calls=[];
 runInNewContext(script,{window,location:{origin},fetch:async(url,options)=>{calls.push({url,options});return {ok:true,url:origin+'/api/mobile/release/mobile',type:'basic',headers:{get:()=> 'b'.repeat(64)},json:async()=>payload,...changes};}});
 await tick();await tick();return {window,calls,value:window.syntheticSlot.value};
}
test('actual Java fetch script is fixed, credentialed, redirect rejecting and returns only bounded fields',async()=>{
 const {calls,value}=await run();assert.equal(calls.length,1);assert.equal(calls[0].url,origin+'/api/mobile/release/mobile');
 assert.equal(calls[0].options.method,'GET');assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.credentials,'same-origin');assert.equal(calls[0].options.cache,'no-store');
 const parsed=JSON.parse(value);assert.deepEqual(Object.keys(parsed.metadata).sort(),['sha256','size','versionCode','versionName']);assert.equal(parsed.session,'b'.repeat(64));
 for(const changes of [{url:'https://other.test/api/mobile/release/mobile'},{ok:false},{type:'cors'},{headers:{get:()=>null}}])assert.equal((await run(changes)).value,'error');
 for(const payload of [{...body,size:25165825},{...body,versionCode:'16'},{...body,versionName:'2.0.4;extra'},{...body,sha256:'no'}])assert.equal((await run({},payload)).value,'error');
 assert.doesNotMatch(script,/document\.cookie|JavascriptInterface/);
});
test('late fetch cannot write into a cancelled or replaced document slot',async()=>{
 let resolve;const window={};runInNewContext(script,{window,location:{origin},fetch:()=>new Promise(r=>resolve=r)});
 const replacement={value:'new attempt'};window.syntheticSlot=replacement;
 resolve({ok:true,url:origin+'/api/mobile/release/mobile',type:'basic',headers:{get:()=> 'b'.repeat(64)},json:async()=>body});await tick();await tick();assert.equal(window.syntheticSlot,replacement);assert.equal(replacement.value,'new attempt');
});
