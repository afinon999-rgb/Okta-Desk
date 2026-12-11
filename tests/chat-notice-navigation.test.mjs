import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {backToChatList,goto,gotoChatView,installChatNoticeNavigation,openChatNotice} from '../src/client/navigation.js';

const dm='#topics/dm%3Aowner?view=direct&message=84';
function browser(t,hash,pathname='/',userActivation,userAgent=''){
  const win=new EventTarget(),worker=new EventTarget(),stack=[{hash,state:null}];
  let index=0;
  win.location={pathname,get hash(){return stack[index].hash;}};
  win.history={
    get state(){return stack[index].state;},
    replaceState(state,_,hash){stack[index]={hash,state};},
    pushState(state,_,hash){stack.splice(++index,Infinity,{state,hash});},
    back(){if(index>0){index--;win.dispatchEvent(new Event('hashchange'));}},
    forward(){if(index+1<stack.length){index++;win.dispatchEvent(new Event('hashchange'));}}
  };
  t.mock.getter(globalThis,'navigator',()=>({serviceWorker:worker,userActivation,userAgent}));
  globalThis.window=win;globalThis.document={hidden:false};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  return {win,worker,stack};
}

test('an Apple edge swipe returns a tapped thread to its own list once, including after browser Forward',t=>{
  const {win}=browser(t,'#materials','/',{hasBeenActive:true},'iPad');
  win.innerWidth=820;
  const back=t.mock.method(win.history,'back');
  installChatNoticeNavigation();
  function swipe(){
    const touch=x=>({clientX:x,clientY:410,identifier:1});
    const fire=(type,touches,changedTouches=touches)=>{
      const event=Object.assign(new Event(type,{cancelable:true}),{touches,changedTouches});
      win.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fire('touchstart',[touch(1)]);
    const claimed=fire('touchmove',[touch(85)]);
    fire('touchend',[],[touch(260)]);
    return claimed;
  }
  gotoChatView('direct');
  goto('topics','dm:owner');
  win.dispatchEvent(new Event('hashchange'));
  assert.equal(swipe(),true);
  assert.equal(back.mock.callCount(),1);
  assert.equal(win.location.hash,'#topics?view=direct');
  assert.equal(swipe(),false);
  win.history.forward();
  assert.equal(swipe(),true);
  assert.equal(back.mock.callCount(),2);
  assert.equal(win.location.hash,'#topics?view=direct');
  goto('materials');
  goto('topics','dm:owner');
  assert.equal(swipe(),false);
  assert.equal(back.mock.callCount(),2);
});

test('first browser Back from a cold chat notification opens that folder; reload and forward do not duplicate it',t=>{
  const {win,stack}=browser(t,dm);
  installChatNoticeNavigation();
  assert.deepEqual(stack.map(x=>x.hash),['#topics?view=direct',dm]);
  win.dispatchEvent(new Event('hashchange'));
  assert.equal(stack.length,2);
  backToChatList();assert.equal(win.location.hash,'#topics?view=direct');
  win.history.forward();assert.equal(win.location.hash,dm);assert.equal(stack.length,2);
  goto('topics','dm:owner');
  assert.equal(stack.length,2);assert.equal(win.location.hash,'#topics/dm%3Aowner?view=direct');
  win.history.back();assert.equal(win.location.hash,'#topics?view=direct');
});

test('focused notification opens from the current section, preserves it and reuses the immediate folder',t=>{
  const {win,worker,stack}=browser(t,'#materials');
  installChatNoticeNavigation();
  let accepted=0;
  function delivered(hash){
    const message=Object.assign(new Event('message'),{data:{kind:'okta-open-chat',path:'/'+hash},ports:[{postMessage:()=>accepted++}]});
    worker.dispatchEvent(message);
  }
  delivered(dm);delivered(dm);
  assert.equal(accepted,2);assert.deepEqual(stack.map(x=>x.hash),['#materials','#topics?view=direct',dm]);
  delivered('#topics/dm%3Apeer?view=direct&message=85');assert.equal(stack.length,3);
  win.history.back();assert.equal(win.location.hash,'#topics?view=direct');
  win.history.back();assert.equal(win.location.hash,'#materials');
  openChatNotice('general','domodedovo',70);
  assert.equal(stack.at(-2).hash,'#topics?region=domodedovo');
  win.history.back();assert.equal(win.location.hash,'#topics?region=domodedovo');
  openChatNotice('general','domodedovo',99);assert.equal(stack.filter(x=>x.hash==='#topics?region=domodedovo').length,1);
});

test('regular anchor links keep their original prior route; other push destinations retain normal history',t=>{
  const {win,stack}=browser(t,'#overview');
  installChatNoticeNavigation();
  goto('topics','note','','kmv',12);
  assert.equal(stack.length,2);win.history.back();assert.equal(win.location.hash,'#overview');
  goto('support');assert.equal(stack.length,2);
  openChatNotice('lead:brew:night','global',11);
  assert.equal(stack.at(-2).hash,'#topics?view=lead');
});

test('a warm service worker click waits for the board to acknowledge the route',async()=>{
  const handlers={},origin='https://desk.test',posted=[],navigated=[];
  const client={url:origin+'/',focus:async()=>{},navigate:async path=>navigated.push(path),
    postMessage(data,ports){posted.push(data.path);ports[0].postMessage(true);ports[0].close();}};
  const self={location:{origin},addEventListener:(kind,fn)=>handlers[kind]=fn,
    clients:{matchAll:async()=>[client],openWindow:async path=>navigated.push(path)}};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL,MessageChannel,setTimeout,clearTimeout});
  let result;
  handlers.notificationclick({notification:{data:{path:'/'+dm},close(){}},waitUntil(p){result=p;}});
  await result;
  assert.deepEqual(posted,['/'+dm]);assert.deepEqual(navigated,[]);
});

test('a device close request in a fresh standalone window consumes only the first Back',t=>{
  const {win,stack}=browser(t,dm,'/',{hasBeenActive:false});
  let watcher;
  win.CloseWatcher=class{
    constructor(){watcher=this;}
    destroy(){this.destroyed=true;}
  };
  installChatNoticeNavigation();
  watcher.onclose();
  assert.equal(watcher.destroyed,true);assert.equal(win.location.hash,'#topics?view=direct');
  assert.equal(stack.length,2);
  openChatNotice('lead:brew:test','global',14);assert.ok(!watcher.destroyed);
  win.dispatchEvent(new Event('click'));
  assert.equal(watcher.destroyed,true);assert.equal(win.location.hash,'#topics/lead%3Abrew%3Atest?view=lead&message=14');
});


test('service worker closes notifications only after their chat or section is viewed',async()=>{
  const handlers={},closed=[];
  const notices=[
    {data:{kind:'okta-chat',room:'handover',seq:10,path:'/#topics/handover?region=kmv'},close(){closed.push('old');}},
    {data:{kind:'okta-chat',room:'handover',seq:12,path:'/#topics/handover?region=kmv'},close(){closed.push('new');}},
    {data:{kind:'okta-chat',room:'other',seq:8,path:'/#topics/other?region=kmv'},close(){closed.push('other');}},
    {data:{path:'/#support'},close(){closed.push('support');}},
    {data:{path:'/#tasks/task-1?day=2026-12-07'},close(){closed.push('task');}},
    {data:{path:'/#poker?table=2'},close(){closed.push('poker');}}
  ];
  const self={location:{origin:'https://desk.test'},addEventListener:(kind,fn)=>handlers[kind]=fn,
    registration:{getNotifications:async()=>notices},clients:{matchAll:async()=>[]}};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL,MessageChannel,setTimeout,clearTimeout});
  async function message(data){let pending;handlers.message({data,waitUntil(p){pending=p;}});await pending;}
  await message({kind:'okta-chat-read',room:'handover',seq:10});
  assert.deepEqual(closed,['old']);
  await message({kind:'okta-route-viewed',path:'/#support'});assert.deepEqual(closed,['old','support']);
  await message({kind:'okta-route-viewed',path:'/#tasks/task-2?day=2026-12-07'});assert.deepEqual(closed,['old','support']);
  await message({kind:'okta-route-viewed',path:'/#tasks/task-1?day=2026-12-08'});assert.deepEqual(closed,['old','support','task']);
  await message({kind:'okta-route-viewed',path:'/#poker?table=1'});assert.deepEqual(closed,['old','support','task','poker']);
});

test('a background push removes only old Android notices the server confirms as read',async()=>{
  const closed=[],handlers={},shown=[];
  const notices=[10,20].map(seq=>({data:{kind:'okta-chat',room:'test',seq},close(){closed.push(seq);}}));
  const self={registration:{getNotifications:async()=>notices,showNotification:async title=>shown.push(title)},clients:{matchAll:async()=>[]},addEventListener:(name,fn)=>handlers[name]=fn};
  let status=503;
  const fetch=async(url,init)=>{
    assert.equal(url,'/api/activity/notifications');assert.equal(init.credentials,'same-origin');
    assert.deepEqual(JSON.parse(init.body).notifications.map(n=>n.seq),[10,20]);
    return new Response(JSON.stringify({keep:[1]}),{status});
  };
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,fetch,URL});
  async function push(){
    let pending;handlers.push({data:{json:()=>({kind:'test',path:'/#topics'})},waitUntil:p=>pending=p});await pending;
  }
  await push();assert.deepEqual(closed,[]);status=200;await push();assert.deepEqual(closed,[10]);assert.equal(shown.length,2);
});
