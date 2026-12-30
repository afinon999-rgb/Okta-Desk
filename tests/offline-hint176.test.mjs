import test from 'node:test';
import assert from 'node:assert/strict';
import {apiWithTimeout,setClientWorkspace,webRequestPending} from '../src/client/api.js';
import {readChatPage} from '../src/client/chat-request.js';

const settle=async()=>{for(let i=0;i<60;i++)await Promise.resolve()};
const tick=async(t,n)=>{t.mock.timers.tick(n);await settle()};

for(const mode of ['false offline','until online','actual outage','no reset','different account','hidden','no missed tick']){
  test('stale network hint and authenticated recovery: '+mode,async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
    globalThis.window=Object.assign(new EventTarget(),{location:{hash:'#topics/demo'}});
    globalThis.document=Object.assign(new EventTarget(),{hidden:false});
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    setClientWorkspace('fest','reader');
    const old=[],events=[];
    let tries=0,reads=0;
    const owner=new AbortController();
    t.after(async()=>{
      owner.abort();await settle();delete navigator.onLine;
      setClientWorkspace('');delete globalThis.window;delete globalThis.document;
      assert(!webRequestPending());
    });
    t.mock.method(globalThis,'fetch',(url,{signal,method})=>{
      assert(!method);
      if(url==='/api/state'){
        tries++;
        if(mode==='actual outage'||mode!=='no reset'&&tries===1)throw new TypeError('network reset');
        return Response.json({viewer:{id:mode==='different account'?'other':'reader',active_format:'fest'}});
      }
      reads++;
      if(reads===1){old.push(signal);return new Promise(()=>{});}
      assert(old[0].aborted);
      return Response.json({messages:[]});
    });
    readChatPage('thread?id=demo',null,owner.signal,undefined,true,undefined,()=>mode!=='no missed tick'&&Date.now()>=5000)
     .then(()=>events.push(Date.now()),()=>{});
    await settle();await tick(t,5350);
    const recovery=apiWithTimeout('state',undefined,12000,{}).result.catch(e=>e.message);
    await settle();
    assert.equal(reads,1);
    if(mode==='until online')delete navigator.onLine;
    if(mode==='hidden')document.hidden=true;
    await tick(t,750);await recovery;await settle();
    const expected=['false offline','until online'].includes(mode);
    assert.deepEqual(events,expected?[6100]:[]);
    assert.equal(reads,expected?2:1);
    assert.equal(tries,['no reset','hidden'].includes(mode)?1:2);
  });
}
