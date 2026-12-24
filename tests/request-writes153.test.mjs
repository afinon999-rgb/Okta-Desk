import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import {api,setClientWorkspace} from '../src/client/api.js';
import {emailAuth} from '../src/client/email-session.js';
import {requestDeadline} from '../src/client/request-deadline.js';
import {trackDirectUpload,cancelFileUploads} from '../src/client/chunk-upload.js';

const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const held=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
for(const endpoint of ['task','topic','profile','expenses','role/profile','role/archive','payroll/rates','message/edit?region=kmv','direct','direct/group','direct/group-invite']){
  for(const stage of ['fetch','body'])test(`${endpoint}: hanging ${stage} is bounded, no automatic retry, late work ignored`,async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0,signal;const late=held();
    t.mock.method(globalThis,'fetch',async(_path,options)=>{calls++;signal=options.signal;return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};});
    const body={id:'synthetic'},writing=api(endpoint,body),failure=assert.rejects(writing,e=>e.code==='request_timeout'&&/подтвердить/.test(e.message));
    await flush();t.mock.timers.tick(19999);await flush();assert.equal(signal.aborted,false);t.mock.timers.tick(1);await failure;assert.equal(signal.aborted,true);
    late.resolve(stage==='fetch'?Response.json({late:true}):{late:true});await flush();assert.equal(calls,1);
    t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({fresh:true});});assert.deepEqual(await api(endpoint,body),{fresh:true});assert.equal(calls,2);
  });
}
for(const action of ['login','logout'])for(const stage of ['fetch','body'])test(`auth ${action}: ${stage} releases at 20s, cancellation and retry are explicit`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const late=held();let signal,calls=0;
  t.mock.method(globalThis,'fetch',async(_url,options)=>{signal=options.signal;calls++;return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};});
  const pending=emailAuth(action,{synthetic:true}),failure=assert.rejects(pending,e=>e.code==='request_timeout'&&/подтвердить/.test(e.message));await flush();t.mock.timers.tick(20000);await failure;
  assert.equal(signal.aborted,true);late.resolve(stage==='fetch'?Response.json({late:true}):{late:true});await flush();assert.equal(calls,1);
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true}));assert.deepEqual(await emailAuth(action,{}),{ok:true});
});
for(const status of [401,403,429])for(const kind of ['form','auth'])test(`${kind}: hanging HTTP ${status} body retains status without retry`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return {status,ok:false,json:()=>new Promise(()=>{})};});
  const pending=kind==='form'?api('task',{id:'synthetic'}):emailAuth('login',{}),failure=assert.rejects(pending,e=>e.status===status);
  await flush();t.mock.timers.tick(20000);await failure;t.mock.timers.tick(60000);await flush();assert.equal(calls,1);
});
test('switching account rejects old writes and aborted screens ignore late auth results',async t=>{
  const late=held();t.mock.method(globalThis,'fetch',async()=>late.promise);
  setClientWorkspace('brew','synthetic-one');const writing=api('task',{id:'synthetic'}),failure=assert.rejects(writing,e=>e.cancelled);await flush();setClientWorkspace('fest','synthetic-two');late.resolve(Response.json({id:'stale'}));await failure;
  const authLate=held(),controller=new AbortController();t.mock.method(globalThis,'fetch',async()=>authLate.promise);
  const auth=emailAuth('login',{},'same-origin',controller.signal),cancelled=assert.rejects(auth,e=>e.cancelled);await flush();controller.abort();await cancelled;authLate.resolve(Response.json({member_id:'stale'}));await flush();
  setClientWorkspace('','');
});

async function chunks(bindings){
  const source=readFileSync(new URL('../src/client/chunk-upload.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'');
  const built=await transform(source,{format:'cjs'}),module={exports:{}};
  const scope={requestDeadline,sessionHeaders:()=>({}),...bindings};new Function(...Object.keys(scope),'module','exports',built.code)(...Object.values(scope),module,module.exports);return module.exports;
}
for(const [route,budget] of [['uploads/begin',30000],['uploads/finish',60000],['uploads/status?id=synthetic',20000]])test(`${route} bounds its body independently of heavy writes`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let signal;
  t.mock.method(globalThis,'fetch',async(_url,options)=>{signal=options.signal;return {ok:true,status:200,json:()=>new Promise(()=>{})};});
  const pending=api(route,route.includes('status')?undefined:{id:'synthetic'}),failure=assert.rejects(pending,e=>e.code==='request_timeout');await flush();t.mock.timers.tick(budget);await failure;assert.equal(signal.aborted,true);
});
test('a hung part response body releases and retry uses its previous session and skips acknowledged parts',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let first=true,partSignal;const ids=[];
  const upload=await chunks({api:async(path,body)=>{if(path==='uploads/begin'){ids.push(body.id);return {parts:first?[]:[0],received:first?0:1,complete:false};}if(path==='uploads/finish')return {complete:true};throw Error(path);},fetch:async(_url,options)=>{partSignal=options.signal;return {ok:true,status:200,json:()=>new Promise(()=>{})};}});
  const file=new File(['a'],'synthetic.mp4'),pending=upload.uploadChunks({target:'support'},file),failure=assert.rejects(pending,e=>e.code==='request_timeout');await flush();t.mock.timers.tick(120000);await failure;assert.equal(partSignal.aborted,true);
  first=false;await upload.uploadChunks({target:'support'},file);assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
});
for(const status of [401,403,429])test(`part HTTP ${status} keeps its status even if its body never settles`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0;
  const upload=await chunks({api:async()=>({parts:[],received:0,complete:false}),fetch:async()=>{calls++;return {status,ok:false,json:()=>new Promise(()=>{})};}});
  const pending=upload.uploadChunks({target:'support'},new File(['a'],'synthetic.mp4')),failure=assert.rejects(pending,e=>e.status===status&&e.code==='request_timeout');
  await flush();t.mock.timers.tick(120000);await failure;t.mock.timers.tick(240000);await flush();assert.equal(calls,1);
});
test('checking has a 240s outer deadline including a stuck body and never accepts its late completion',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let complete=false,checkSignal;const ids=[],late=held(),progress=[];
  const upload=await chunks({api:async(path,body,signal)=>{if(path==='uploads/begin'){ids.push(body.id);return {parts:[0],received:1,status:'checking',complete:false};}if(path.startsWith('uploads/status')){checkSignal=signal;return complete?{complete:true}:late.promise;}throw Error(path);}});
  const file=new File(['a'],'synthetic.mp4'),pending=upload.uploadChunks({target:'support'},file,(...args)=>progress.push(args)),failure=assert.rejects(pending,e=>e.code==='request_timeout');await flush();t.mock.timers.tick(240000);await failure;assert.equal(checkSignal.aborted,true);
  const count=progress.length;late.resolve({complete:true});await flush();assert.equal(progress.length,count);complete=true;await upload.uploadChunks({target:'support'},file);assert.equal(ids[0],ids[1]);
});
test('small XHR has a finite timeout and cancellation reaches its active request',async()=>{
  const source=readFileSync(new URL('../src/client/collections.jsx',import.meta.url),'utf8');const code=source.slice(source.indexOf('function directUpload('),source.indexOf('export function upload('));let request;
  class XHR{constructor(){request=this;this.upload={};}open(){}setRequestHeader(){}send(){}abort(){this.onabort();this.onloadend();}}
  const upload=new Function('XMLHttpRequest','sessionHeaders','trackDirectUpload',code+';return directUpload;')(XHR,()=>({}),trackDirectUpload),file=new File(['a'],'synthetic.pdf');
  const pending=upload('synthetic',file,()=>{}),failure=assert.rejects(pending,/Повторить загрузку/);assert.equal(request.timeout,120000);request.ontimeout();request.onloadend();await failure;
  const next=upload('synthetic',file,()=>{}),cancelled=assert.rejects(next,/Повторить загрузку/);cancelFileUploads(file);await cancelled;
});
