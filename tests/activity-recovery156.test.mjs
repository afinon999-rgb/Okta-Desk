import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {apiWithTimeout,webRequestPending} from '../src/client/api.js';
import {activityNotice} from '../src/client/activity-notice.js';
import {refreshRequests,shareSnapshot} from '../src/client/refresh.js';
const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
const item=(seq,kind='message')=>({seq,kind,created_at:Date.now(),topic_id:'example'});
const notice=(worker,seq,extra={})=>{const event=new Event('message');event.data={kind:'okta-chat',room:'example',seq,category:'message',...extra};worker.dispatchEvent(event);};
async function active(transport,format='brew',initial=true){
  const source=readFileSync(new URL('../src/client/activity.jsx',import.meta.url),'utf8');
  const hook=source.slice(source.indexOf('export function useActivity('),source.indexOf('function contextFor(')).replace('export function','function');
  const polls=[],states=[],cleanups=[],doc=new EventTarget(),win=new EventTarget(),worker=new EventTarget(),calls=[],rings=[],storage=new Map();doc.hidden=false;
  const holder={feed:{latest:item(10),items:[]}};
  const ctx=vm.createContext({activityNotice,Date,Map,Number,Boolean,String,Promise,empty:{items:[],total:0},
    useState:value=>{const state={value:typeof value==='function'?value():value};states.push(state);return [state.value,next=>{state.value=typeof next==='function'?next(state.value):next;}];},
    useRef:value=>({current:value}),useCallback:fn=>fn,useMemo:fn=>fn(),useEffect:fn=>{cleanups.push(fn());},
    refreshRequests,shareSnapshot,createChatNotificationSync:()=>({sync:async()=>{},cancel(){}}),apiWithTimeout:transport||(path=>{calls.push(path);return {result:Promise.resolve(holder.feed).then(value=>({value,etag:''}))};}),
    document:doc,window:win,navigator:{serviceWorker:worker},
    pollWhileVisible:(_,wake,hide)=>{polls.push({wake,hide});return ()=>{};},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}
  });
  vm.runInContext(hook,ctx);
  const api=ctx.useActivity({id:'reader',home_format:format,active_format:format,staff_access:true},(seq,channel)=>rings.push([seq,channel]));if(initial)await api.refresh();
  return {api,worker,doc,win,polls,states,calls,rings,holder,dispose:()=>cleanups.forEach(fn=>fn?.())};
}
test('online supersedes an old Wi-Fi snapshot and ignores its late response',async()=>{
  const a=await active(),pending=deferred();a.holder.feed=pending.promise;a.polls[0].wake();await flush();const before=a.calls.length;
  a.holder.feed={latest:item(11),items:[item(11)]};a.win.dispatchEvent(new Event('online'));await flush();assert.equal(a.calls.length,before+1);
  pending.resolve({latest:item(10),items:[]});await flush();assert.equal(a.states[0].value.latest.seq,11);assert.equal(a.rings.length,1);a.dispose();
});
for(const systemSound of [false,true])test('system sound does not chime again on resume; marker '+systemSound,async()=>{
  const a=await active();a.doc.hidden=true;a.doc.dispatchEvent(new Event('visibilitychange'));a.polls[0].hide();
  a.holder.feed={latest:item(11),items:[item(11)]};notice(a.worker,11,systemSound?{systemSound:true}:{});await flush();
  a.doc.hidden=false;a.doc.dispatchEvent(new Event('visibilitychange'));a.polls[0].wake();await flush();assert.equal(a.rings.length,0);assert.equal(a.states[1].value,null);assert.equal(a.states[0].value.items.length,1);a.dispose();
});
test('a recent verified mention below latest rings once and clears after read; a late response after leaving is ignored',async()=>{
  const a=await active(),fresh={...item(9,'mention'),notice_at:Date.now()};
  a.holder.feed={latest:item(10),items:[fresh]};notice(a.worker,9,{category:'mention'});await flush();assert.equal(a.rings.length,1);assert.equal(a.states[1].value.seq,9);
  notice(a.worker,9,{category:'mention'});await flush();assert.equal(a.rings.length,1);
  a.holder.feed={latest:item(10),items:[]};await a.api.refresh();assert.equal(a.states[1].value,null);
  const pending=deferred();a.holder.feed=pending.promise;a.api.refresh();await flush();a.dispose();pending.resolve({latest:item(11),items:[item(11)]});await flush();assert.equal(a.rings.length,1);
});
test('two pushes during a pending thread read coalesce into one trailing request',async()=>{
  const source=readFileSync(new URL('../src/client/chat.jsx',import.meta.url),'utf8');
  const start=source.indexOf('const load=useCallback('),end=source.indexOf('  useEffect(()=>{\n    const root=feed.current;',start);assert.ok(start>=0&&end>start);
  const worker=new EventTarget(),doc=new EventTarget(),win=new EventTarget(),polls=[],cleanups=[],calls=[],pending=deferred();doc.hidden=false;let response=pending.promise;
  const ctx=vm.createContext({window:win,document:doc,navigator:{serviceWorker:worker},useEffect:fn=>cleanups.push(fn()),useCallback:f=>f,reads:refreshRequests(),fetchPage:()=>{calls.push(1);return response;},
    pollWhileVisible:(_,wake,hide)=>{polls.push({wake,hide});return ()=>{};},topic:{id:'example'},publishing:false,alive:{current:true},abortReads:()=>{},accessVersion:{current:0},Date});
  vm.runInContext(source.slice(start,end),ctx);polls[0].wake();await flush();response=Promise.resolve();notice(worker,11);notice(worker,12);await flush();assert.equal(calls.length,1);
  pending.resolve();await flush();assert.equal(calls.length,2);cleanups.forEach(fn=>fn?.());
});
for(const format of ['brew','fest'])test(format+' activity supersedes a stuck body once and releases the pending counter during online bursts',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
  const calls=[],first=deferred(),second=deferred();
  t.mock.method(globalThis,'fetch',async(_path,options)=>{
    calls.push(options);const seq=calls.length;
    return {ok:true,status:200,json:()=>seq===2?first.promise:seq===3?second.promise:{items:[],latest:item(10)}};
  });
  const a=await active(apiWithTimeout,format);a.polls[0].wake();await flush();
  for(let i=0;i<20;i++){t.mock.timers.tick(100);a.win.dispatchEvent(new Event('online'));await flush();}
  assert.equal(calls.length,3);assert(calls[1].signal.aborted);assert(!calls[2].signal.aborted);
  second.resolve({items:[item(11)],latest:item(11)});await flush();
  assert(!webRequestPending());assert.equal(a.states[0].value.latest.seq,11);
  first.resolve({items:[],latest:item(9)});await flush();assert.equal(a.states[0].value.latest.seq,11);
  a.dispose();
});
test('online during an unsuccessful activity recovery is coalesced, and hiding drops queued work',async t=>{
  const a=await active(),held=deferred();
  a.holder.feed=held.promise;a.win.dispatchEvent(new Event('online'));await flush();
  for(let i=0;i<10;i++)a.win.dispatchEvent(new Event('online'));
  a.holder.feed={items:[],latest:item(11)};
  held.resolve(Promise.reject(Error('offline')));await flush();
  assert.equal(a.calls.length,3);assert.equal(a.states[0].value.latest.seq,11);
  a.polls[0].hide();const next=deferred();a.holder.feed=next.promise;
  a.win.dispatchEvent(new Event('online'));await flush();a.win.dispatchEvent(new Event('online'));
  a.doc.hidden=true;a.polls[0].hide();next.resolve(Promise.reject(Error('offline')));await flush();
  assert.equal(a.calls.length,4);a.dispose();
});
test('only passive feed reads yield to the visible state and thread',async()=>{
  const flags=[];
  const h=await active((path,data,deadline,recovery)=>{
    flags.push(recovery.passive);
    return {result:Promise.resolve({value:{latest:item(10),items:[]},etag:''})};
  });
  h.polls[0].wake();await flush();
  h.win.dispatchEvent(new Event('focus'));await flush();
  notice(h.worker,11);await flush();
  await h.api.refresh();
  assert.deepEqual(flags,[false,true,true,false,false]);
  h.dispose();
});

test('a silent foreground push during first activity load still alerts for the same recent unread row exactly once',async()=>{
  for(const mode of ['foreground','background','history','missing','other','old']){
    const a=await active(undefined,'brew',false);
    const row={...item(11),created_at:Date.now()-(mode==='old'?180000:1500)};
    const feed={latest:row,items:mode==='missing'?[]:[row]},wait=deferred();
    a.holder.feed=wait.promise;const first=a.api.refresh();await flush();a.holder.feed=feed;
    if(mode!=='history')notice(a.worker,mode==='other'?12:11,mode==='background'?{systemSound:true}:{});
    wait.resolve(feed);await first;await flush();await a.api.refresh();await flush();
    assert.equal(a.rings.length,mode==='foreground'?1:0,mode);
    assert.equal(a.states[1].value?.seq,mode==='foreground'?11:undefined,mode);
    a.dispose();
  }
});

for(const burst of [[11,10],[10,11],[11,12],[11,11]]){
  test('a second startup push never suppresses a different unread message '+burst.join(','),async()=>{
    const a=await active(undefined,'brew',false);
    const row={...item(11),created_at:Date.now()-1500};
    const feed={latest:row,items:[row]},wait=deferred();
    a.holder.feed=wait.promise;const first=a.api.refresh();await flush();a.holder.feed=feed;
    for(const seq of burst)notice(a.worker,seq);
    wait.resolve(feed);await first;await flush();await a.api.refresh();await flush();
    assert.equal(a.rings.length,1);
    assert.equal(a.states[1].value?.seq,11);
    a.dispose();
  });
}

test('after missing 304 validator the next ordinary poll can recover via unconditional read', async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    const validator=options.headers['If-None-Match'];
    calls.push(validator);
    return validator?new Response(null,{status:304}):Response.json({total:3,items:[]},{headers:{ETag:'"1"'}});
  });
  const a=await active(apiWithTimeout);
  t.after(a.dispose);
  await a.api.refresh();assert(a.states[2].value);
  await a.api.refresh();assert.deepEqual(calls,[undefined,'"1"',undefined]);assert.equal(a.states[2].value,'');
});
