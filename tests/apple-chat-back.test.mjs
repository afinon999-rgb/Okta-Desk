import assert from 'node:assert/strict';
import test from 'node:test';
import {finishAppleChatDocument,openAppleChatDocument,watchAppleChatSwipe} from '../src/client/apple-chat-back.js';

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
});

test('a chat edge swipe ignores taps, ordinary scroll, pinch, orientation changes and a cancelled gesture',t=>{
  const {win,countBack}=apple(t,thread);
  watchAppleChatSwipe(thread);
  const touch=(x,y,id=1)=>({clientX:x,clientY:y,identifier:id});
  const send=(type,touches,changed=touches,cancelable=true)=>{
    const e=Object.assign(new Event(type,{cancelable}),{touches,changedTouches:changed});win.dispatchEvent(e);return e.defaultPrevented;
  };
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
