import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {pollWhileVisible,refreshRequests} from '../src/client/refresh.js';

// Exercise the actual component's request/effect closures with controlled network ordering.
function fixture(hidden=false){
  const source=readFileSync(new URL('../src/client/owner-ai.jsx',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('export default function OwnerAI() {'),source.indexOf('  const job =')).replace('export default ','');
  const values=[],pending=[],effects=[],listeners=new Map();let tick,cleanup;
  const doc={hidden,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  const context=vm.createContext({crypto,document:doc,refreshRequests,
    pollWhileVisible:(every,wake,hide)=>pollWhileVisible(every,wake,hide,doc),
    useState:initial=>{const index=values.length;values.push(typeof initial==='function'?initial():initial);return [values[index],value=>values[index]=value];},
    useRef:current=>({current}),useEffect:fn=>effects.push(fn),
    api:(path,body)=>new Promise((resolve,reject)=>pending.push({body,resolve,reject})),
    apiWithTimeout:()=>{let reject;const item={};const result=new Promise((resolve,no)=>{reject=no;pending.push(Object.assign(item,{resolve,reject:no}));});return {result,abort:()=>{item.aborted=true;}};},
  });
  // pollWhileVisible uses module-global timers: replace those only while installing the effect.
  const interval=globalThis.setInterval,clear=globalThis.clearInterval;
  globalThis.setInterval=fn=>{tick=fn;return 1;};globalThis.clearInterval=()=>{};
  let component;
  try{component=vm.runInContext(body+'return {load,send};}\nOwnerAI();',context);cleanup=effects[0]();}
  finally{globalThis.setInterval=interval;globalThis.clearInterval=clear;}
  return {values,pending,component,tick:()=>tick?.(),hide:()=>{doc.hidden=true;listeners.get('visibilitychange')();},
    show:()=>{doc.hidden=false;const old=globalThis.setInterval;globalThis.setInterval=fn=>{tick=fn;return 1;};try{listeners.get('visibilitychange')();}finally{globalThis.setInterval=old;}},cleanup};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('owner polling joins pending reads, pauses while hidden and rejects stale results and errors',async()=>{
  const f=fixture();await flush();assert.equal(f.pending.length,1);
  for(let i=0;i<12;i++)f.tick();await flush();assert.equal(f.pending.length,1);
  f.hide();for(let i=0;i<12;i++)f.tick();await flush();assert.equal(f.pending.length,1);
  f.show();await flush();assert.equal(f.pending.length,2);
  f.pending[1].resolve({jobs:[{id:'new'}]});await flush();
  assert.equal(f.pending[0].aborted,true);f.pending[0].resolve({jobs:[{id:'stale'}]});await flush();
  assert.equal(f.values[0][0].id,'new');assert.equal(f.values[4],'');
  f.component.load();await flush();f.cleanup();f.pending[2].resolve({jobs:[{id:'unmounted'}]});await flush();assert.equal(f.values[0][0].id,'new');
});
test('owner actions invalidate old reads, preserve idempotency and refresh after completion',async()=>{
  const f=fixture();await flush();const action=f.component.send('create');await flush();
  assert.equal(f.pending[1].body.action,'create');const id=f.pending[1].body.id;
  f.pending[0].reject(new Error('old failure'));await flush();assert.equal(f.values[4],'');
  f.pending[1].reject(new Error('retry'));await action;await flush();
  assert.equal(f.values[3],'retry');assert.equal(f.pending.length,3);
  const retry=f.component.send('create');await flush();assert.equal(f.pending[3].body.id,id);
  f.pending[3].resolve({jobs:[{id}]});await retry;await flush();
  f.pending[2].resolve({jobs:[{id:'before write'}]});await flush();assert.equal(f.values[0][0].id,id);
  f.cleanup();f.pending[4].resolve({jobs:[]});await flush();assert.equal(f.values[0][0].id,id);
});

test('owner polling resumes after a timed-out read and avoids work hidden before microtask',async()=>{
 const f=fixture();f.hide();await flush();assert.equal(f.pending.length,0);
 f.show();await flush();assert.equal(f.pending.length,1);
 f.pending[0].reject(new Error('Сервер долго отвечает. Попробуйте ещё раз.'));await flush();
 assert.match(f.values[4],/долго/);f.tick();await flush();assert.equal(f.pending.length,2);
 f.pending[1].resolve({jobs:[{id:'recovered'}]});await flush();assert.equal(f.values[4],'');assert.equal(f.values[0][0].id,'recovered');f.cleanup();
});
