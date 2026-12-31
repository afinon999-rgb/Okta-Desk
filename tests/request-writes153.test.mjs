import {watchWrite} from '../src/client/section-diagnostics.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import {api,beginWebRequest,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {emailAuth} from '../src/client/email-session.js';
import {requestDeadline} from '../src/client/request-deadline.js';
import {trackDirectUpload,cancelFileUploads} from '../src/client/chunk-upload.js';

const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const held=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
for(const endpoint of ['writeoffs','entry/publish','notebook','done','removeTask','letters/create','letters/reply',
  'staff/decision','staff/email-decision','staff/application-edit','account/staff-profile',
  'staff/email-link','staff/email-dismiss','staff/email-self','account/phone','task/comments','direct/hide',
  'topic/archive-news','topic/move','topic/pin','message/pin','message/unread','message/reaction','chat/moderation',
  'chat/participants','direct/group-member','group-topic','group-topic/order','group-topic/pin','direct/scheduled','direct/scheduled/cancel',
  'task','topic','profile','expenses','role/profile','role/archive','payroll/rates','message/edit?region=kmv','direct','direct/group','direct/group-invite']){
  for(const stage of ['fetch','body'])test(`${endpoint}: hanging ${stage} is bounded, no automatic retry, late work ignored`,async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0,signal;const late=held();
    t.mock.method(globalThis,'fetch',async(_path,options)=>{calls++;signal=options.signal;return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};});
    const body={id:'synthetic'},writing=api(endpoint,body),failure=assert.rejects(writing,e=>e.code==='request_timeout'&&/подтвердить/.test(e.message));
    await flush();t.mock.timers.tick(['writeoffs','entry/publish'].includes(endpoint)?59999:19999);await flush();assert.equal(signal.aborted,false);t.mock.timers.tick(1);await failure;assert.equal(signal.aborted,true);assert(!webRequestPending());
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
  const scope={beginWebRequest,requestDeadline,watchWrite,sessionHeaders:()=>({}),...bindings};new Function(...Object.keys(scope),'module','exports',built.code)(...Object.values(scope),module,module.exports);return module.exports;
}
for(const [route,budget] of [['uploads/begin',30000],['uploads/finish',60000],['uploads/status?id=synthetic',20000]])test(`${route} bounds its body independently of heavy writes`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let signal;
  t.mock.method(globalThis,'fetch',async(_url,options)=>{signal=options.signal;return {ok:true,status:200,json:()=>new Promise(()=>{})};});
  const pending=api(route,route.includes('status')?undefined:{id:'synthetic'}),failure=assert.rejects(pending,e=>e.code==='request_timeout');await flush();t.mock.timers.tick(budget);await failure;assert.equal(signal.aborted,true);
});
test('a hung part response body releases and retry uses its previous session and skips acknowledged parts',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let first=true,partSignal;const ids=[];
  const upload=await chunks({api:async(path,body)=>{if(path==='uploads/begin'){ids.push(body.id);return {parts:first?[]:[0],received:first?0:1,complete:false};}if(path==='uploads/finish')return {complete:true};throw Error(path);},fetch:async(_url,options)=>{partSignal=options.signal;return {ok:true,status:200,json:()=>new Promise(()=>{})};}});
  const file=new File(['a'],'synthetic.mp4'),pending=upload.uploadChunks({target:'support'},file),failure=assert.rejects(pending,e=>e.code==='request_timeout');await flush();assert(webRequestPending());t.mock.timers.tick(120000);await failure;assert.equal(partSignal.aborted,true);assert(!webRequestPending());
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
  const file=new File(['a'],'synthetic.mp4'),pending=upload.uploadChunks({target:'support'},file,(...args)=>progress.push(args)),failure=assert.rejects(pending,e=>e.code==='request_timeout');await flush();assert(webRequestPending());t.mock.timers.tick(240000);await failure;assert.equal(checkSignal.aborted,true);assert(!webRequestPending());
  const count=progress.length;late.resolve({complete:true});await flush();assert.equal(progress.length,count);complete=true;await upload.uploadChunks({target:'support'},file);assert.equal(ids[0],ids[1]);
});
test('small XHR has a finite timeout and cancellation reaches its active request',async()=>{
  const source=readFileSync(new URL('../src/client/collections.jsx',import.meta.url),'utf8');const code=source.slice(source.indexOf('function directUpload('),source.indexOf('export function upload('));let request;
  let fail=false;
  class XHR{constructor(){request=this;this.upload={};}open(){}setRequestHeader(){}send(){if(fail)throw Error('offline');}abort(){this.onabort();this.onloadend();}}
  const upload=new Function('XMLHttpRequest','sessionHeaders','trackDirectUpload','watchWrite',code+';return directUpload;')(XHR,()=>({}),trackDirectUpload,watchWrite),file=new File(['a'],'synthetic.pdf');
  const pending=upload('synthetic',file,()=>{}),failure=assert.rejects(pending,/Повторить загрузку/);assert.equal(request.timeout,120000);assert(webRequestPending());request.ontimeout();request.onloadend();await failure;assert(!webRequestPending());
  const next=upload('synthetic',file,()=>{}),cancelled=assert.rejects(next,/Повторить загрузку/);cancelFileUploads(file);await cancelled;assert(!webRequestPending());
  fail=true;await assert.rejects(upload('synthetic',file,()=>{}),/offline/);assert(!webRequestPending());
  fail=false;const success=upload('synthetic',file,()=>{});assert(webRequestPending());
  request.status=200;request.onload();request.onloadend();await success;assert(!webRequestPending());
});
test('aborted body and late completion cannot release a parallel logout',async t=>{
  const first=held(),logout=held(),controller=new AbortController();
  t.mock.method(globalThis,'fetch',async url=>({ok:true,status:200,json:()=>url.endsWith('logout')?logout.promise:first.promise}));
  const read=api('synthetic-read',undefined,controller.signal);
  await flush();assert(webRequestPending());controller.abort();
  await assert.rejects(read,e=>e.cancelled);assert(!webRequestPending());
  const writing=emailAuth('logout',{});await flush();assert(webRequestPending());
  first.resolve({});await flush();assert(webRequestPending());
  logout.resolve({});await writing;assert(!webRequestPending());
});
test('direct transfer guards include the local read, provided bytes, received body and database commit',async t=>{
  const {offerLocalFile,openDeviceFile}=await import('../src/client/device-files.js');
  const bytes=new Uint8Array([1,2,3]),blob=new Blob([bytes]);
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
  const file={digest,name:'synthetic.bin',size:3,mime:'application/octet-stream'};
  const provide=held(),receive=held(),writing=held(),original=globalThis.indexedDB;
  setClientWorkspace('brew','fixture');
  t.after(()=>{setClientWorkspace('','');if(original)globalThis.indexedDB=original;else delete globalThis.indexedDB;});
  let cached=true;
  const store={get:()=>({result:cached?{bytes,mime:file.mime}:null}),put:()=>({})};
  const db={transaction(_,mode){
    const tx={objectStore:()=>store};
    if(mode==='readwrite')writing.resolve(tx);else queueMicrotask(()=>tx.oncomplete());
    return tx;
  }};
  globalThis.indexedDB={open(){const req={result:db};queueMicrotask(()=>req.onsuccess());return req;}};
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('/provide?'))return provide.promise;
    if(url.includes('/request?'))return Response.json({id:'test'});
    assert.match(url,/\/receive\?/);return {ok:true,blob:()=>receive.promise};
  });
  const serving=offerLocalFile('fixture',{id:'demo',token:'test',digest},new AbortController().signal);
  assert(webRequestPending());await flush();assert(webRequestPending());
  provide.resolve({ok:true});await serving;assert(!webRequestPending());
  cached=false;
  const controller=new AbortController();
  const opening=openDeviceFile('fixture',{token:'test',author:'other',device_file:file,seq:1},controller.signal);
  await flush();assert(webRequestPending());receive.resolve(blob);
  const tx=await writing.promise;controller.abort();assert(webRequestPending());
  tx.oncomplete();await opening;assert(!webRequestPending());
});

for(const route of ['letters/read','letters/mine'])for(const stage of ['fetch','body'])test(route+' POST '+stage+' expires on the read budget without a save warning',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const late=held(),calls=[];
  t.mock.method(globalThis,'fetch',async(_path,options)=>{calls.push(options);return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};});
  const failed=assert.rejects(api(route,{}),e=>e.code==='request_timeout'&&!/сохранение/.test(e.message));
  await flush();t.mock.timers.tick(11999);assert(webRequestPending());
  t.mock.timers.tick(1);await failed;assert(!webRequestPending());assert(calls[0].signal.aborted);
  late.resolve(stage==='fetch'?Response.json({}):{});await flush();assert.equal(calls.length,1);
});
test('a timed-out reply retains text and token, a successful manual retry preserves subsequent edits',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const source=readFileSync(new URL('../src/client/letters.jsx',import.meta.url),'utf8');
  const code=source.slice(source.indexOf('  async function send(e)'),source.indexOf('  const messages='));
  const calls=[],first=held(),second=held(),attempt={current:null},sending={current:false};
  let draft='test',error,busy;
  const bindings={api,attempt,sending,entry:{id:'fixture'},inbox:false,load:async()=>{},
    setError:value=>error=value,setBusy:value=>busy=value,setText:fn=>draft=fn(draft)};
  const send=()=>new Function(...Object.keys(bindings),'text',code+';return send({preventDefault(){}});')(...Object.values(bindings),draft);
  t.mock.method(globalThis,'fetch',async(_path,options)=>{calls.push(JSON.parse(options.body));return calls.length===1?first.promise:second.promise;});
  const initial=send();await flush();t.mock.timers.tick(20000);await initial;
  assert.equal(draft,'test');assert(!busy);assert.match(error,/подтвердить/);assert.equal(calls.length,1);
  first.resolve(Response.json({}));await flush();assert.equal(draft,'test');
  const retry=send();await flush();assert.equal(calls[0].token,calls[1].token);
  draft='next';second.resolve(Response.json({}));await retry;assert.equal(draft,'next');assert(!webRequestPending());
});

for(const [route,budget,body] of [
  ['message/delete',90000,{topic_id:'chat',seq:7}],
  ['topic/remove',90000,{id:'chat',confirm:'chat',through_seq:7}],
  ['topic/preference',20000,{topic:'chat',flag:'muted',enabled:true}],
  ['topic/preference',20000,{topic:'chat',flag:'pinned',enabled:false}]
]){
  const warning=route==='topic/preference'?/подтвердить сохранение/:/подтвердить удаление/;
  for(const region of ['kmv','domodedovo'])for(const stage of ['fetch','body']){
    const endpoint=route+'?region='+region;
    test(endpoint+' '+(body.flag||'')+' hanging '+stage+' releases on its own deadline without replay or stale completion',async t=>{
      t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
      const late=held(),logout=held(),calls=[];
      t.mock.method(globalThis,'fetch',async(url,options)=>{
        if(url.endsWith('/logout'))return logout.promise;
        calls.push({url,options});
        if(calls.length>1)return Response.json({fresh:true});
        return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};
      });
      const failure=assert.rejects(api(endpoint,body),e=>e.code==='request_timeout'&&warning.test(e.message));
      await flush();t.mock.timers.tick(budget-1);await flush();
      const {url,options}=calls[0];
      assert.equal(url,'/api/'+endpoint);assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),body);
      assert(webRequestPending());assert(!options.signal.aborted);
      t.mock.timers.tick(1);await failure;assert(!webRequestPending());assert(options.signal.aborted);
      t.mock.timers.tick(120000);await flush();assert.equal(calls.length,1);
      const leaving=emailAuth('logout',{});await flush();assert(webRequestPending());
      late.resolve(stage==='fetch'?Response.json({late:true}):{late:true});await flush();
      assert(webRequestPending());assert.equal(calls.length,1);
      logout.resolve(Response.json({}));await leaving;assert(!webRequestPending());
      assert.deepEqual(await api(endpoint,body),{fresh:true});assert.equal(calls.length,2);assert(!webRequestPending());
    });
  }
  test(route+' '+(body.flag||'')+' keeps connection and access failures distinct without resending',async t=>{
    let calls=0;
    t.mock.method(globalThis,'fetch',async()=>{
      if(++calls===1)throw new TypeError('offline');
      return Response.json({error:'Нет доступа.'},{status:403});
    });
    await assert.rejects(api(route+'?region=kmv',body),route==='topic/preference'?/Сохранение не подтверждено/:warning);
    assert.equal(calls,1);assert(!webRequestPending());
    await assert.rejects(api(route+'?region=domodedovo',body),e=>e.status===403&&e.message==='Нет доступа.');
    assert.equal(calls,2);assert(!webRequestPending());
  });
}
