import assert from 'node:assert/strict';
import test from 'node:test';
import {stagedAppleList,finishAppleChatDocument,openAppleChatDocument,watchAppleChatSwipe} from '../src/client/apple-chat-back.js';

const folder='#topics?view=direct',thread='#topics/dm%3Apeer?view=direct&message=71';
function apple(t,hash=folder){
  const win=new EventTarget(),storage=new Map(),assigned=[];
  let url=new URL('https://desk.test/?keep=value'+hash),back=0;
  win.location={get href(){return url.href;},get hash(){return url.hash;},assign(value){assigned.push(value);url=new URL(value);}};
  win.history={state:{boardRoute:folder},replaceState(state,_,value){url=new URL(value,url);this.state=state;},back(){back++;}};
  win.sessionStorage={setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)};
  win.innerWidth=390;win.visualViewport={scale:1};
  t.mock.getter(globalThis,'navigator',()=>({userAgent:'Macintosh',platform:'MacIntel',maxTouchPoints:5,userActivation:{hasBeenActive:false}}));
  globalThis.window=win;globalThis.document={readyState:'loading'};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  return {win,storage,assigned,countBack:()=>back};
}

test('Apple stages a different document after load, keeps other query values and consumes its launch only once',async t=>{
  const {win,assigned,storage}=apple(t);
  assert.equal(openAppleChatDocument(thread,folder),true);
  assert.equal(assigned.length,0);
  const parent=new URL(win.location.href);assert.equal(parent.hash,folder);assert.equal(parent.searchParams.get('desk_chat_list'),'1');
  win.dispatchEvent(new Event('load'));await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(assigned.length,1);
  const next=new URL(assigned[0]);assert.equal(next.hash,thread);assert.equal(next.searchParams.has('desk_chat_list'),false);
  assert.equal(next.searchParams.get('keep'),'value');assert.ok(next.searchParams.get('desk_chat_launch'));
  assert.equal(finishAppleChatDocument(thread,folder),true);
  assert.equal(storage.size,0);assert.equal(new URL(win.location.href).search,'?keep=value');
  assert.equal(finishAppleChatDocument(thread,folder),false);
  assert.deepEqual(win.history.state,{boardRoute:thread,boardFrom:folder,chatNotice:true});
  win.dispatchEvent(new Event('pagehide'));
});

function touchInput(win){
  const touch=(x,y,id=1)=>({clientX:x,clientY:y,identifier:id});
  const send=(type,touches,changed=touches,cancelable=true)=>{
    const e=Object.assign(new Event(type,{cancelable}),{touches,changedTouches:changed});win.dispatchEvent(e);return e.defaultPrevented;
  };
  return {touch,send};
}

test('a chat edge swipe ignores taps, ordinary scroll, pinch, orientation changes and a cancelled gesture',t=>{
  const {win,countBack}=apple(t,thread);
  watchAppleChatSwipe(thread);
  const {touch,send}=touchInput(win);
  const start=()=>send('touchstart',[touch(2,150)]);
  start();send('touchend',[],[touch(2,150)]);
  start();assert.equal(send('touchmove',[touch(6,240)]),false);send('touchend',[],[touch(200,240)]);
  start();assert.equal(send('touchmove',[touch(60,150),touch(30,145,2)]),false);send('touchend',[],[touch(180,150)]);
  start();send('touchmove',[touch(55,152)]);win.dispatchEvent(new Event('orientationchange'));send('touchend',[],[touch(200,150)]);
  start();send('touchcancel',[]);send('touchend',[],[touch(200,150)]);
  start();send('touchmove',[touch(55,152)]);send('touchmove',[touch(135,152)],undefined,false);send('touchend',[],[touch(200,150)]);
  assert.equal(countBack(),0);
  start();assert.equal(send('touchmove',[touch(65,152)]),true);send('touchend',[],[touch(172,153)]);assert.equal(countBack(),1);
  start();send('touchmove',[touch(65,152)]);send('touchend',[],[touch(172,153)]);assert.equal(countBack(),1);
});

for(const sparse of ['without intermediate moves','with an uncancelable move']){
  test('a completed iPhone edge swipe returns once '+sparse,t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const {win,countBack}=apple(t,thread),{touch,send}=touchInput(win);
    watchAppleChatSwipe(thread);
    send('touchstart',[touch(1,375)]);
    if(sparse==='with an uncancelable move')assert.equal(send('touchmove',[touch(7,375)],undefined,false),false);
    send('touchend',[],[touch(302,375)],false);
    assert.equal(countBack(),0);
    t.mock.timers.runAll();assert.equal(countBack(),1);
    win.dispatchEvent(new Event('popstate'));t.mock.timers.runAll();assert.equal(countBack(),1);
  });
}

test('native navigation, a new touch and a changed thread cancel a pending Apple fallback',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {win,countBack}=apple(t,thread),{touch,send}=touchInput(win);
  watchAppleChatSwipe(thread);
  for(const cancel of [
    ()=>win.dispatchEvent(new Event('popstate')),
    ()=>win.dispatchEvent(new Event('hashchange')),
    ()=>send('touchstart',[touch(125,375)]),
    ()=>{win.location.assign('https://desk.test/'+folder);},
    ()=>win.dispatchEvent(new Event('pagehide'))
  ]){
    win.location.assign('https://desk.test/'+thread);
    send('touchstart',[touch(1,375)]);
    send('touchend',[],[touch(302,375)],false);
    cancel();t.mock.timers.runAll();assert.equal(countBack(),0);
  }
});

test('a sparse drag outside the edge, with zoom or over a short or diagonal distance keeps the chat open',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {win,countBack}=apple(t,thread),{touch,send}=touchInput(win);
  watchAppleChatSwipe(thread);
  for(const [x,endX,endY,scale] of [[35,302,375,1],[1,65,375,1],[1,302,600,1],[1,302,375,1.3]]){
    win.visualViewport.scale=1;
    send('touchstart',[touch(x,375)]);
    win.visualViewport.scale=scale;
    send('touchend',[],[touch(endX,endY)],false);
    t.mock.timers.runAll();assert.equal(countBack(),0);
  }
});

test('Apple list starts only after returning from the cold document, not during the initial pageshow',async t=>{
  const {win,assigned}=apple(t);
  t.mock.timers.enable({apis:['setTimeout']});
  assert.equal(stagedAppleList(),undefined);
  assert.equal(openAppleChatDocument(thread,folder),true);
  let mounted=0;
  const waiting=stagedAppleList().then(()=>mounted++);
  win.dispatchEvent(new Event('load'));
  win.dispatchEvent(new Event('pageshow'));
  t.mock.timers.tick(1);
  assert.equal(assigned.length,1);
  t.mock.timers.tick(9500);
  await Promise.resolve();
  assert.equal(mounted,0);
  win.dispatchEvent(new Event('pagehide'));
  t.mock.timers.tick(9000);
  await Promise.resolve();
  assert.equal(mounted,0);
  win.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  await waiting;
  win.dispatchEvent(new Event('popstate'));
  assert.equal(mounted,1);
  assert.equal(stagedAppleList(),undefined);
});

for (const mode of ['cancel','denied','lost storage','missing nonce']) {
  test('Apple staged list can render after navigation is interrupted: '+mode,async t=>{
    const {win,assigned,storage}=apple(t);
    t.mock.timers.enable({apis:['setTimeout']});
    assert.equal(openAppleChatDocument(thread,folder),true);
    const waiting=stagedAppleList();
    if(mode==='cancel')win.dispatchEvent(new Event('hashchange'));
    if(mode==='denied')win.location.assign=()=>{throw new Error('test refused');};
    if(mode==='lost storage')win.sessionStorage.getItem=()=>{throw new Error('test storage blocked');};
    if(mode==='missing nonce')storage.clear();
    win.dispatchEvent(new Event('load'));
    t.mock.timers.tick(1);
    assert.equal(assigned.length,0);
    assert.equal(stagedAppleList(),undefined);
    await waiting;
  });
}
