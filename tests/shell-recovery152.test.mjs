import test from 'node:test';
import assert from 'node:assert/strict';
import {api,apiWithTimeout,ordinaryReadTimeout} from '../src/client/api.js';
import {refreshRequests} from '../src/client/refresh.js';
import {deferredResource,sectionLoadTimeout} from '../src/client/deferred-resource.js';
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const held=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
for(const stage of ['fetch','JSON'])test(`ordinary GET releases hung ${stage}, ignores late work and accepts manual retry`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0,signal;const late=held();
 t.mock.method(globalThis,'fetch',async(_path,options)=>{calls++;signal=options.signal;return stage==='fetch'?late.promise:{ok:true,status:200,json:()=>late.promise};});
 const read=api('warehouses'),rejected=assert.rejects(read,e=>e.code==='request_timeout');await flush();t.mock.timers.tick(ordinaryReadTimeout);await rejected;assert.equal(signal.aborted,true);assert.equal(calls,1);
 late.resolve(stage==='fetch'?Response.json({old:true}):{old:true});await flush();
 t.mock.method(globalThis,'fetch',async()=>Response.json({fresh:true}));assert.deepEqual(await api('warehouses'),{fresh:true});
});
test('POST and heavy GET retain their budgets and are never automatically repeated',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const pending=[],calls=[];
 t.mock.method(globalThis,'fetch',async(path,options)=>{const wait=held();pending.push(wait);calls.push({path,options});return wait.promise;});
 const writing=api('material',{draft:'synthetic'}),pdf=api('document-page?id=synthetic');let settled=0;writing.then(()=>settled++);pdf.then(()=>settled++);await flush();t.mock.timers.tick(60000);await flush();assert.equal(settled,0);assert.equal(calls.length,2);
 for(const wait of pending)wait.resolve(Response.json({}));await Promise.all([writing,pdf]);
});
for(const status of [401,403,429,404])test(`state HTTP ${status} never retries`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({error:'synthetic'},{status});});
 await assert.rejects(apiWithTimeout('state',undefined,12000,{visible:()=>true}).result,e=>e.status===status);t.mock.timers.tick(1000);assert.equal(calls,1);
});
for(const kind of ['network','server','timeout'])test(`visible state retries ${kind} once, sharing polls without a storm`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0;const group=refreshRequests();
 t.mock.method(globalThis,'fetch',async()=>{calls++;if(kind==='network')throw Error('offline');if(kind==='server')return Response.json({},{status:503});return new Promise(()=>{});});
 const refresh=()=>group.run((current,signal)=>apiWithTimeout('state',undefined,12000,{current,signal,visible:()=>true}).result,true);
 const first=refresh(),rejected=assert.rejects(first);await flush();assert.equal(refresh(),first);
 if(kind==='timeout'){t.mock.timers.tick(12000);await flush();}
 t.mock.timers.tick(749);await flush();assert.equal(calls,1);t.mock.timers.tick(1);await flush();assert.equal(calls,2);
 if(kind==='timeout')t.mock.timers.tick(12000);await rejected;t.mock.timers.tick(60000);await flush();assert.equal(calls,2);
});
for(const phase of ['pending','delay'])test(`context/privacy invalidation cancels state recovery during ${phase}`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const group=refreshRequests();let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;if(phase==='pending')return new Promise(()=>{});throw Error('offline');});
 const read=group.run((current,signal)=>apiWithTimeout('state',undefined,12000,{current,signal,visible:()=>true}).result),rejected=assert.rejects(read,e=>e.cancelled);await flush();group.invalidate();await rejected;t.mock.timers.tick(60000);await flush();assert.equal(calls,1);
});
test('a hidden screen suppresses state retry even if visibility changes without an abort',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0,visible=true;
 t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('offline');});const read=apiWithTimeout('state',undefined,12000,{visible:()=>visible}).result,rejected=assert.rejects(read);await flush();visible=false;t.mock.timers.tick(750);await rejected;assert.equal(calls,1);
});
for(const stage of ['JS','CSS'])test(`deferred ${stage} hang is finite; manual retry accepts only fresh resources`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const links=[],originalDocument=globalThis.document;t.after(()=>{if(originalDocument===undefined)delete globalThis.document;else globalThis.document=originalDocument;});globalThis.document={createElement:()=>({remove(){this.removed=true;}}),head:{append:link=>links.push(link)}};
 let calls=0;const late=held(),Component=()=>{};
 const preload=deferredResource(()=>{calls++;return stage==='JS'&&calls===1?late.promise:Promise.resolve({default:Component});},stage==='CSS'?'/synthetic-recovery.css':null);
 const first=preload(),rejected=assert.rejects(first,e=>e.code==='request_timeout');assert.equal(preload(),first);await flush();t.mock.timers.tick(sectionLoadTimeout);await rejected;
 if(stage==='CSS')assert.equal(links[0].removed,true);const retry=preload();await flush();if(stage==='CSS')links[1].onload();assert.equal((await retry).default,Component);late.resolve({default:()=>{}});await flush();assert.equal((await preload()).default,Component);assert.equal(calls,2);
});

for(const status of [401,403,429])test(`state headers ${status} suppress retry even when the error JSON never settles`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return {status,ok:false,json:()=>new Promise(()=>{})};});
 const result=apiWithTimeout('state',undefined,12000,{visible:()=>true}).result,rejected=assert.rejects(result,e=>e.status===status);await flush();t.mock.timers.tick(12000);await rejected;t.mock.timers.tick(1000);assert.equal(calls,1);
});

test('pre-main startup timer reveals only an empty anonymous screen and late main hides it',async t=>{
 const {watchStartupRecovery,finishStartupRecovery}=await import('../src/client/startup-recovery.js');let timer,handler,reloads=0,hasChildren=false;
 const fallback={dataset:{},hidden:false,querySelector:()=>({addEventListener:(_name,fn)=>{handler=fn;},removeEventListener(){}})},gate={hidden:true,dataset:{}},doc={documentElement:{dataset:{}},defaultView:{setTimeout:fn=>{timer=fn;},clearTimeout(){},location:{reload:()=>reloads++}},getElementById:id=>id==='root'?{hasChildNodes:()=>hasChildren}:id==='session-check'?gate:fallback};
 watchStartupRecovery(doc);timer();assert.equal(fallback.dataset.visible,'true');assert.equal(reloads,0);handler({preventDefault(){}});assert.equal(reloads,1);
 delete fallback.dataset.visible;gate.hidden=false;timer();assert.equal(fallback.dataset.visible,undefined);gate.hidden=true;hasChildren=true;timer();assert.equal(fallback.dataset.visible,undefined);hasChildren=false;gate.dataset.launchAppReady='true';timer();assert.equal(fallback.dataset.visible,undefined);
 finishStartupRecovery(doc);assert.equal(doc.documentElement.dataset.startupReady,'true');assert.equal(fallback.hidden,true);
});


test('state query lifecycle preserves initial and post-write reads across equivalent routes, but cancels replaced contexts',async t=>{
 const {readFileSync}=await import('node:fs');const vm=await import('node:vm');
 const source=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
 const block=source.split('\n').find(line=>line.includes('return ()=>requests.invalidate();},[refresh,requests]'));
 assert(block);
 const requests=refreshRequests();let previousDeps,cleanup,signal,calls=0,seen=[];
 const React={useLayoutEffect:(fn,deps)=>{if(!previousDeps||deps.some((value,i)=>value!==previousDeps[i])){cleanup?.();cleanup=fn();}previousDeps=deps;}};
 const render=refresh=>vm.runInNewContext(block,{React,requests,refresh});const sharedRefresh=()=>{};render(sharedRefresh);
 let reply=held();t.mock.method(globalThis,'fetch',async()=>{calls++;return reply.promise;});
 const read=()=>requests.run(async(current,own)=>{signal=own;const value=await apiWithTimeout('state?chat=1',undefined,12000,{signal:own,current,visible:()=>true}).result;if(current())seen.push(value);});
 const initial=read();render(sharedRefresh);await flush();assert.equal(calls,1);assert.equal(signal.aborted,false);reply.resolve(Response.json({groups:['synthetic']}));await initial;
 // A committed removal navigates group -> direct list, then refreshes immediately.
 // Both routes need the same state fields. Its fresh snapshot must survive layout.
 reply=held();const updated=read();render(sharedRefresh);await flush();assert.equal(calls,2);assert.equal(signal.aborted,false);reply.resolve(Response.json({groups:[]}));await updated;assert.deepEqual(seen.at(-1),{groups:[]});
 // A different query, role/session callback or account lifetime replaces refresh.
 for(const context of ['query','role','account']){reply=held();const stale=read(),rejected=assert.rejects(stale,e=>e.cancelled);await flush();render(()=>context);await rejected;assert.equal(signal.aborted,true);reply.resolve(Response.json({stale:true}));await flush();}
 assert.equal(seen.length,2);assert.equal(calls,5);cleanup();
});


test('manual CSS recovery gives a failed immutable asset its own bounded same-origin URL and caches success',async t=>{
 const {stylesheet}=await import('../src/client/deferred-resource.js');const links=[],doc={createElement:()=>({remove(){}}),head:{append:link=>links.push(link)}};
 const href='/assets/conversation-ABC12345.css';const first=stylesheet(href,undefined,doc),rejected=assert.rejects(first);assert.equal(links[0].href,href);links[0].onerror();await rejected;
 const second=stylesheet(href,undefined,doc);assert.equal(links[1].href,href+'?retry=1');links[1].onload();await second;assert.equal(stylesheet(href,undefined,doc),second);assert.equal(links.length,2);
 const other='https://unrelated.invalid/conversation-ABC12345.css';const remote=stylesheet(other,undefined,doc),failed=assert.rejects(remote);links[2].onerror();await failed;const remoteRetry=stylesheet(other,undefined,doc);assert.equal(links[3].href,other);links[3].onload();await remoteRetry;
});

test('real static Worker resolves CSS retry query to the same immutable build asset',async()=>{
 const {build}=await import('esbuild'),{packagedAsset}=await import('../scripts/web-release.mjs');const css='body{color:inherit}';
 const js='export default true;',assets={'/assets/conversation-ABC12345.css':packagedAsset(css,'.css'),'/assets/chat-ABC12345.js':packagedAsset(js,'.js')};
 const bundled=await build({entryPoints:['src/server/worker.js'],write:false,bundle:true,format:'esm',platform:'node',plugins:[{name:'synthetic-css',setup(p){p.onResolve({filter:/^virtual:/},args=>({path:args.path,namespace:'synthetic'}));p.onLoad({filter:/.*/,namespace:'synthetic'},args=>({contents:JSON.stringify(args.path==='virtual:coffee-assets'?assets:{installers:{},channels:{}}),loader:'json'}));}}]});
 const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
 for(const query of ['','?retry=1','?retry=3']){const response=await worker.fetch(new Request('https://desk.test/assets/conversation-ABC12345.css'+query),{});assert.equal(response.status,200);assert.equal(await response.text(),css);assert.match(response.headers.get('Content-Type'),/^text\/css/);}
 for(const query of ['?retry=1','?retry=2','?retry=3']){const response=await worker.fetch(new Request('https://desk.test/assets/chat-ABC12345.js'+query),{});assert.equal(response.status,200);assert.equal(await response.text(),js);assert.match(response.headers.get('Content-Type'),/javascript/);}
});
