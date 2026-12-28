import test from 'node:test';
import {execFileSync} from 'node:child_process';
test('double blocked external scripts keep a usable neutral startup screen in Chromium and WebKit',()=>{
 console.log(execFileSync('python3',[new URL('./startup-double-script-browser.py',import.meta.url).pathname],{encoding:'utf8'}).trim());
});

import assert from 'node:assert/strict';
import {watchEntryFailure} from '../src/client/startup-recovery.js';

test('startup recovery waits for a trusted failure and connectivity, protecting live forms and launch choices',()=>{
 for(const guard of ['root','draft','choice','storage','started','none']){
  let failure,online,delay,reloads=0,marker;
  const script={getAttribute:()=>'/assets/okta-desk-ABCD1234.js',addEventListener:(type,fn)=>{assert.equal(type,'error');failure=fn;}};
  const gate={dataset:{},querySelector:()=>null},root={hasChildNodes:()=>guard==='root'};
  const win={navigator:{onLine:false},location:{reload(){reloads++;}},
   setTimeout(fn){delay=fn;return 1;},clearTimeout(){delay=null;},
   addEventListener(type,fn){if(type==='online')online=fn;},removeEventListener(type){if(type==='online')online=null;},
   sessionStorage:{getItem(){return marker;},setItem(_,value){if(guard==='storage')throw Error('disabled');marker=value;}}};
  const doc={defaultView:win,documentElement:{dataset:{}},querySelector:selector=>selector.startsWith('script')?script:guard==='draft'?{}:null,
   getElementById:id=>id==='root'?root:id==='session-check'?gate:null};
  watchEntryFailure(doc);
  assert(!delay);failure({isTrusted:true});delay();assert.equal(reloads,0);assert(online);
  if(guard==='choice')gate.dataset.launchChoice='topics';
  if(guard==='started')doc.documentElement.dataset.startupReady='true';
  win.navigator.onLine=true;online();assert(!online);
  assert.equal(reloads,guard==='none'?1:0,guard);
 }
});
