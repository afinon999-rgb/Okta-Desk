import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {activityNotice} from '../src/client/activity-notice.js';
import {refreshRequests,shareSnapshot} from '../src/client/refresh.js';
const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
const item=(seq,kind='message')=>({seq,kind,created_at:Date.now(),topic_id:'example'});
const notice=(worker,seq,extra={})=>{const event=new Event('message');event.data={kind:'okta-chat',room:'example',seq,category:'message',...extra};worker.dispatchEvent(event);};
async function active(){
  const source=readFileSync(new URL('../src/client/activity.jsx',import.meta.url),'utf8');
  const hook=source.slice(source.indexOf('export function useActivity('),source.indexOf('function contextFor(')).replace('export function','function');
  const polls=[],states=[],cleanups=[],doc=new EventTarget(),win=new EventTarget(),worker=new EventTarget(),calls=[],rings=[],storage=new Map();doc.hidden=false;
  const holder={feed:{latest:item(10),items:[]}};
  const ctx=vm.createContext({activityNotice,Date,Map,Number,Boolean,String,Promise,empty:{items:[],total:0},
    useState:value=>{const state={value:typeof value==='function'?value():value};states.push(state);return [state.value,next=>{state.value=typeof next==='function'?next(state.value):next;}];},
    useRef:value=>({current:value}),useCallback:fn=>fn,useMemo:fn=>fn(),useEffect:fn=>{cleanups.push(fn());},
    refreshRequests,shareSnapshot,createChatNotificationSync:()=>({sync:async()=>{},cancel(){}}),apiWithTimeout:path=>{calls.push(path);return {result:Promise.resolve(holder.feed)};},
    document:doc,window:win,navigator:{serviceWorker:worker},
    pollWhileVisible:(_,wake,hide)=>{polls.push({wake,hide});return ()=>{};},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}
  });
  vm.runInContext(hook,ctx);
  const api=ctx.useActivity({id:'reader',home_format:'brew',active_format:'brew',staff_access:true},(seq,channel)=>rings.push([seq,channel]));await api.refresh();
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
