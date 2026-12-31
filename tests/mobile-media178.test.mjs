import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webRequestPending} from '../src/client/api.js';
import {chatFileTimeout,writeChatMessage} from '../src/client/chat-request.js';
import {isMobileWebView,initializeMobileSettings,mobileSaveState} from '../src/client/mobile-settings.js';
import {observeSilentWebUpdates} from '../src/client/web-update.js';
const source=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
const flush=async()=>{for(let i=0;i<32;i++)await Promise.resolve();};

test('older WebViews can resolve a launch marker, test own properties and generate secure v4 operation IDs',()=>{
  const compat=source('webview-compat.js');
  assert.match(source('app.jsx'),/^import '.\/webview-compat.js';/);
  const secure=vm.createContext({isSecureContext:true,crypto:{getRandomValues:b=>crypto.getRandomValues(b)}});
  vm.runInContext('delete Array.prototype.at;delete Object.hasOwn;',secure);
  vm.runInContext(compat,secure);
  assert.equal(vm.runInContext('[11,21].at(-1)',secure),21);
  assert.equal(vm.runInContext('[21].at(-2)',secure),undefined);
  assert.equal(vm.runInContext('Object.hasOwn({files:[]}, "files")&&!Object.hasOwn({},"toString")',secure),true);
  const uuid=secure.crypto.randomUUID;
  const ids=new Set(Array.from({length:16},()=>uuid()));
  assert.equal(ids.size,16);
  for(const id of ids)assert.match(id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  vm.runInContext(compat,secure);assert.equal(secure.crypto.randomUUID,uuid);
  const insecure={isSecureContext:false,crypto:{getRandomValues:b=>b}};
  vm.runInNewContext(compat,insecure);assert.equal(insecure.crypto.randomUUID,undefined);
});

for(const route of ['video-message','voice-message'])for(const stage of ['network','body','abort','denied']){
  test(route+' releases the pending update guard without replaying the POST — '+stage,async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
    const owner=new AbortController(),form=new FormData(),seen=[];
    form.set('token',crypto.randomUUID());form.set('file',new Blob(['synthetic']),'clip.webm');
    const stuck=new Promise(()=>{});
    t.mock.method(globalThis,'fetch',async(url,options)=>{
      assert.equal(options.method,'POST');seen.push({signal:options.signal,token:options.body.get('token')});
      if(seen.length>1)return Response.json({seq:42});
      if(stage==='denied')return Response.json({error:'Нет доступа'},{status:403});
      if(stage==='body')return {ok:true,status:200,json:()=>stuck};
      return stuck;
    });
    const send=()=>writeChatMessage(route+'?topic=test',form,{signal:owner.signal});
    const failed=assert.rejects(send(),error=>stage==='denied'?error.status===403&&!error.deliveryUnknown:
      stage==='abort'?error.cancelled===true:error.deliveryUnknown&&error.code==='chat_timeout'&&/доставку записи/.test(error.message));
    await flush();
    if(stage!=='denied'){
      t.mock.timers.tick(chatFileTimeout-1);await flush();
      assert.equal(webRequestPending(),true);
      if(stage==='abort')owner.abort();else t.mock.timers.tick(1);
    }
    await failed;assert.equal(webRequestPending(),false);
    t.mock.timers.tick(3600000);await flush();assert.equal(seen.length,1);
    if(stage!=='denied')assert(seen[0].signal.aborted);
    if(stage==='network'||stage==='body'){
      assert.equal((await send()).seq,42);assert.equal(seen[0].token,seen[1].token);
    }
  });
}

test('a failed preview import keeps the camera result and never asks the camera again until cancellation',()=>{
  const chat=source('chat.jsx'),file=new File(['fixture'],'camera.webm'),videoInput={current:null};
  let tool=null,cameraCalls=0;
  const context=vm.createContext({videoInput,personal:true,directTool:null,systemVideo:true,readOnly:false,selfMute:null,
    setDirectTool:value=>{tool=context.directTool=value;},lock:{current:false},videoPress:{current:{current:null}},
    focusComposerControl(){},setPanel(){},camera:{current:{click:()=>cameraCalls++}}});
  vm.runInContext(chat.slice(chat.indexOf('  function openVideo()'),chat.indexOf('  const videoPress='))+
    chat.slice(chat.indexOf('  function videoUnavailable()'),chat.indexOf('  const voicePress=')),context);
  context.openVideo();
  const target={files:[file],value:'camera.webm'};
  context.recorded({target});assert.equal(tool,'video');assert.equal(target.value,'');
  context.videoUnavailable();assert.equal(tool,'video-retry');assert.equal(videoInput.current.file,file);
  context.openVideo();assert.equal(cameraCalls,1);
  context.closeVideo();assert.equal(videoInput.current,null);assert.equal(tool,null);
  assert.match(chat,/data-update-sensitive=\{directTool==='video'\|\|directTool==='video-retry'/);
});

for(const mode of ['legacy','blocked first open','pending save','offline hint','offline event']){
  test('quiet update after a new build — '+mode,async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
    let reloads=0,opens=0,probes=0,cleanup;
    const values=new Map(),storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
    const doc=Object.assign(new EventTarget(),{visibilityState:'visible',querySelector:()=>({content:'a'.repeat(64)}),getElementById:()=>({hidden:false})});
    const device=Object.assign(new EventTarget(),{document:doc,navigator:{userAgent:mode==='legacy'?'Android OktaDesk/11':'Android OktaDeskMobile OktaDesk/21',onLine:!mode.startsWith('offline')},
      localStorage:storage,sessionStorage:storage,setTimeout,clearTimeout,
      fetch:async()=>{probes++;return Response.json({build:'b'.repeat(64)});},
      indexedDB:{open(){
        opens++;const req={};if(mode==='blocked first open'&&opens===1)return req;
        req.result={transaction(){
          const tx={objectStore:()=>({openCursor:()=>({})})};
          queueMicrotask(()=>tx.oncomplete());return tx;
        }};
        queueMicrotask(()=>req.onsuccess());return req;
      }}});
    if(isMobileWebView(device)){
      initializeMobileSettings(device).catch(()=>{});await flush();t.mock.timers.tick(1500);await flush();
    }
    const deps={window:device,document:doc,Date,useEffect:fn=>{cleanup=fn();},isMobileWebView,mobileSaveState,observeSilentWebUpdates,
      updateGuard:()=>({editing:()=>false,activeRecently:()=>false,stop(){}}),webRequestPending,hasExpenseDraft:()=>false,hasUnsentMobileDraft:()=>false};
    vm.runInNewContext(source('update-notice.jsx').replace(/^import .*$/gm,'').replace('export function','function')+'\nUpdateNotice({reload});',{...deps,reload:()=>reloads++});
    await flush();
    if(mode.startsWith('offline')){
      assert.equal(probes,0);
      device.dispatchEvent(new Event('desk-read-ready'));await flush();
      if(mode==='offline event')device.dispatchEvent(new Event('offline'));
    }
    let save;
    if(mode==='pending save'){
      const {trackDeviceFile}=await import('../src/client/mobile-settings.js');
      trackDeviceFile(new Promise(resolve=>save=resolve),device);
    }
    t.mock.timers.tick(4100);await flush();
    if(save){assert.equal(reloads,0);save();await flush();}
    if(mode==='blocked first open'){assert.equal(reloads,0);assert.equal(opens,2);}
    t.mock.timers.tick(4100);await flush();
    assert.equal(reloads,mode==='offline event'?0:1);
    if(mode==='legacy')assert.equal(opens,0);
    cleanup();
  });
}

test('a stalled Android file provider does not poison the next photo or video attempt',async t=>{
  const {prepareUploadFile}=await import('../src/client/upload-file.js');
  const {prepareCompatiblePhoto}=await import('../src/client/compatible-photo.js');
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  const jpeg=readFileSync(new URL('./fixtures/media134/scene.jpeg',import.meta.url));
  const file=new File([jpeg],'camera.jpeg',{type:'image/jpeg'}),slice=file.slice.bind(file);
  let reads=0,resolve;
  file.slice=(...args)=>++reads===1?{arrayBuffer:()=>new Promise(done=>resolve=done)}:slice(...args);
  const old=assert.rejects(prepareUploadFile(file),e=>e.code==='request_timeout');
  await flush();t.mock.timers.tick(60000);await old;
  const fresh=await prepareUploadFile(file);assert.equal(reads,2);assert.equal(fresh.file,file);
  resolve(Uint8Array.from([137,80,78,71]).buffer);await flush();
  assert.equal(await prepareUploadFile(file),fresh);
  const read=file.arrayBuffer.bind(file);
  file.arrayBuffer=()=>new Promise(()=>{});
  const blocked=assert.rejects(prepareCompatiblePhoto(file,10000000),e=>e.code==='request_timeout');
  await flush();t.mock.timers.tick(60000);await blocked;file.arrayBuffer=read;
  assert.equal(await prepareCompatiblePhoto(file,10000000),file);
});

for(const kind of ['video','voice']){
  test('actual '+kind+' composer retains its preview and operation after timeout, then retries only on tap',async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
    const code=source('direct-'+kind+'.jsx'),start=code.indexOf('  async function send(');
    const type=kind==='video'?'video/webm':'audio/webm';
    let phase,error,sent=0;
    const clip={type,blob:new Blob(['demo'],{type}),token:crypto.randomUUID(),duration:2500};
    const bindings={clip,topic:{id:'fixture'},replyTo:5,replyPart:1,videoNames:{[type]:'clip.webm'},sending:{current:false},
      transfer:{current:null},player:{current:null},alive:{current:true},AbortController,FormData,URLSearchParams,writeChatMessage,
      setPhase:value=>phase=value,setError:value=>error=value,onSent:()=>sent++};
    const send=vm.runInNewContext(code.slice(start,code.indexOf('\n  }',start)+4)+'\nsend',bindings);
    const calls=[];
    t.mock.method(globalThis,'fetch',async(url,{body})=>{
      calls.push({url,token:body.get('token'),size:body.get('file').size,reply:body.get('reply_to')});
      return calls.length===1?new Promise(()=>{}):Response.json({seq:42});
    });
    const first=send();await flush();assert.equal(phase,'sending');await send();
    t.mock.timers.tick(chatFileTimeout);await first;await flush();
    assert.equal(phase,'preview');assert.match(error,/доставку записи/);
    assert.equal(sent,0);assert.equal(calls.length,1);assert.equal(bindings.transfer.current,null);
    assert.equal(webRequestPending(),false);
    await send();assert.equal(sent,1);assert.equal(calls.length,2);
    assert.deepEqual(calls[0],{url:'/api/'+kind+'-message?topic=fixture',token:clip.token,size:4,reply:'5'});
    assert.deepEqual(calls[1],calls[0]);
  });
}

test('file provider failures show a retry hint without exposing a system path',async()=>{
  const {prepareUploadFile}=await import('../src/client/upload-file.js');
  const file=new File(['fixture'],'camera.jpeg');
  file.slice=()=>{throw new DOMException('/synthetic/path','NotReadableError');};
  await assert.rejects(prepareUploadFile(file),e=>/Повторите попытку/.test(e.message)&&!e.message.includes('/synthetic/'));
});
