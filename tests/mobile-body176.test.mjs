import test from 'node:test';
import assert from 'node:assert/strict';
import {refreshRequests,pollWhileVisible} from '../src/client/refresh.js';
import {apiWithTimeout,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {readChatPage} from '../src/client/chat-request.js';

const settle=async()=>{for(let i=0;i<60;i++)await Promise.resolve()};
const tick=async(t,n)=>{t.mock.timers.tick(n);await settle()};
const thread='thread?region=kmv&id=demo&around=31',activity='activity?chat=all',state='state?chat=1';
const encoder=new TextEncoder();
for(const mode of ['no any','stream idle','stream reset','broken json','slow stream','before headers','cancel','403','429','not the same user','no missed poll','working thread','only headers','after cutoff','offline hint']){
  test('state response and stalled chat polls: '+mode,async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});
    globalThis.window=Object.assign(new EventTarget(),{location:{hash:'#topics/demo?message=31'}});
    globalThis.document=Object.assign(new EventTarget(),{hidden:false});
    setClientWorkspace('fest','reader');
    if(mode==='offline hint')Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    if(mode==='no any'){
      const orig=Object.getOwnPropertyDescriptor(AbortSignal,'any');
      Object.defineProperty(AbortSignal,'any',{configurable:true,value:undefined});
      t.after(()=>Object.defineProperty(AbortSignal,'any',orig));
    }
    const calls=[],dispose=[],completed=[];
    let stream;
    t.mock.method(globalThis,'fetch',(url,init)=>{
      const route=url.split('?')[0].slice(5);
      assert(!init.method);
      const old=calls.find(job=>job.route===route);
      calls.push({route,url,signal:init.signal,ms:Date.now()});
      if(route==='state'){
        if(old)return Response.json({viewer:{id:mode==='not the same user'?'other':'reader',active_format:'fest'}});
        if(mode==='before headers')throw new TypeError('transport reset');
        return new Response(new ReadableStream({start(c){
          stream=c;
          if(mode!=='only headers')c.enqueue(encoder.encode('{"viewer":'));
        }}),{status:mode==='403'||mode==='429'?Number(mode):200});
      }
      if(!old){
        if(mode==='working thread'&&route==='thread')return new Response(new ReadableStream({start(c){c.enqueue(encoder.encode('{"messages":['))}}));
        return new Promise(()=>{});
      }
      assert(old.signal.aborted);
      assert.equal(old.url,url);
      return Response.json({messages:[],items:[]});
    });
    function mount(path,every){
      const reads=refreshRequests();
      const wake=()=>reads.run(async(current,signal)=>{
        try{
          if(path===thread)await readChatPage(path,null,signal,reads.response,true,reads.progress,reads.canReplace);
          else await apiWithTimeout(path,undefined,12000,{signal,retry:false,onResponse:reads.response,onProgress:reads.progress,canReplace:reads.canReplace}).result;
          if(current())completed.push(path.split('?')[0]);
        }catch(e){if(current())reads.failed(e)}
      },true);
      const stop=pollWhileVisible(mode==='no missed poll'?20000:every,()=>reads.poll(wake),reads.invalidate);
      dispose.push(stop,reads.invalidate);
    }
    t.after(async()=>{
      dispose.forEach(fn=>fn());
      await settle();
      if(mode==='offline hint')delete navigator.onLine;
      setClientWorkspace('');delete globalThis.window;delete globalThis.document;
      assert(!webRequestPending());
    });
    mount(thread,5000);mount(activity,6000);
    await settle();await tick(t,mode==='stream idle'?500:mode==='after cutoff'?9400:5350);
    const pending=apiWithTimeout(state,undefined,12000,{opening:true});
    const outcome=pending.result.then(()=>true,e=>e.status||e.cancelled);
    await settle();
    if(mode==='stream idle')await tick(t,6500);
    else if(mode==='cancel')pending.abort();
    else if(mode==='broken json')stream.close();
    else if(mode==='slow stream'){stream.enqueue(encoder.encode('{"id":"reader","active_format":"fest"}}'));stream.close()}
    else if(mode!=='before headers')stream.error(new TypeError('network stream reset'));
    await settle();
    assert.equal(calls.length,3,'no speculative recovery');
    await tick(t,750);
    const result=await outcome;
    if(['403','429'].includes(mode))assert.equal(result,Number(mode));
    const list=calls.map(c=>[c.route,c.ms]);
    const both=['stream idle','no any','stream reset','before headers','only headers','offline hint'].includes(mode);
    const expected=both?['activity','thread']:mode==='working thread'?['activity']:[];
    assert.deepEqual(completed.sort(),expected,JSON.stringify(list));
    assert.equal(calls.length,(['403','429','cancel','slow stream'].includes(mode)?3:4)+expected.length);
  });
}
