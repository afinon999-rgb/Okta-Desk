import test from 'node:test';
import assert from 'node:assert/strict';
import {refreshRequests,pollWhileVisible} from '../src/client/refresh.js';
import {apiWithTimeout,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {readChatPage} from '../src/client/chat-request.js';

const settle=async()=>{for(let i=0;i<60;i++)await Promise.resolve()};
for(const mode of ['early recovery','deferred activity','healthy','503','second reset','headers','hidden','route','workspace','cancel','late tick','silent replacement']){
  test('connection restores before the first missed chat poll: '+mode,async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:0});
    const tick=async n=>{t.mock.timers.tick(n);await settle()};
    globalThis.window=Object.assign(new EventTarget(),{location:{hash:'#topics/test'}});
    globalThis.document=Object.assign(new EventTarget(),{hidden:false});
    setClientWorkspace('fest','reader');
    const calls=[],dispose=[],pending=new Map(),outcomes=[];
    let states=0;
    t.mock.method(globalThis,'fetch',(url,{method,signal})=>{
      assert(!method);
      const route=url.split('?')[0].slice(5);
      if(route==='state'){
        states++;
        if(mode==='503'&&states===1)return Response.json({error:'unavailable'},{status:503});
        if(mode!=='healthy'&&states!==2)throw new TypeError('transport reset');
        return Response.json({viewer:{id:'reader',active_format:'fest'}});
      }
      calls.push([route,Date.now()]);
      if(!pending.has(route))return new Promise(resolve=>pending.set(route,{signal,resolve}));
      assert(pending.get(route).signal.aborted);
      if(mode==='silent replacement')return new Promise(()=>{});
      return Response.json({ok:true});
    });
    function mount(route,every){
      const r=refreshRequests();
      const wake=()=>r.run(async(current,signal)=>{
        try{
          if(route==='thread')await readChatPage('thread?id=test',null,signal,r.response,true,r.progress,r.canReplace);
          else await apiWithTimeout('activity?chat=all',undefined,12000,{retry:false,passive:true,signal,onResponse:r.response,canReplace:r.canReplace}).result;
          if(current())outcomes.push([route,'done']);
        }catch(e){if(current())outcomes.push([route,e.code])}
      },true);
      dispose.push(pollWhileVisible(mode==='late tick'?10000:every,()=>r.poll(wake),r.invalidate),r.invalidate);
    }
    t.after(async()=>{
      dispose.forEach(fn=>fn());await settle();
      setClientWorkspace('');delete globalThis.window;delete globalThis.document;
      assert(!webRequestPending());
    });
    mount('activity',6000);await settle();
    if(mode==='deferred activity'){
      mount('thread',5000);await settle();await tick(0);
      await tick(5000);await tick(100);
      const state=apiWithTimeout('state',undefined,12000,{}).result;
      await settle();await tick(750);await state;
      await tick(150);await tick(4000);
      // The first activity tick came only 1 s after its fetch left the queue.
      assert.deepEqual(calls.filter(([route])=>route==='activity'),[['activity',5000]]);
      await tick(2000);
      assert.deepEqual(calls.at(-1),['activity',12000]);
      assert.deepEqual(outcomes.at(-1),['activity','done']);
      return;
    }
    await tick(0);mount('thread',5000);await settle();
    await tick(500);
    const state=apiWithTimeout('state',undefined,12000,{}).result;
    await settle();await tick(750);await state;
    if(mode==='second reset')await assert.rejects(apiWithTimeout('state',undefined,12000,{retry:false}).result);
    if(mode==='headers')for(const request of pending.values())request.resolve(new Response(new ReadableStream()));
    if(mode==='hidden')document.hidden=true;
    if(mode==='route')window.location.hash='#overview';
    if(mode==='workspace')setClientWorkspace('fest','another');
    if(mode==='cancel')dispose.forEach(fn=>fn());
    await tick(3749);
    assert.deepEqual(calls,[['activity',0],['thread',0]]);
    await tick(1);await tick(1000);
    if(mode==='late tick')await tick(4000);
    if(mode==='early recovery'||mode==='silent replacement'){
      assert.deepEqual(calls.slice(2),[['thread',5000],['activity',6000]]);
      if(mode==='early recovery')assert.deepEqual(outcomes,[['thread','done'],['activity','done']]);
      else{
        await tick(4000);await tick(2000);
        assert.equal(calls.length,4);
        assert.deepEqual(outcomes.sort(),[['activity','request_timeout'],['thread','chat_timeout']]);
      }
    }else assert.equal(calls.length,2);
  });
}
