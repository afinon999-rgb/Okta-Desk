import {webcrypto} from 'node:crypto';
import {previewBinding,validPreviewBinding} from '../src/server/push-preview-binding.js';
import {sha256} from '../src/server/common.js';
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
  assert.deepEqual(closed,[]);
  await message({kind:'okta-chat-read',room:'handover',seq:10,region:'kmv'});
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
    assert.equal(url,'/api/activity/notices');assert.equal(init.credentials,'same-origin');
    const entries=JSON.parse(init.body).events;assert.deepEqual(entries.map(n=>n.seq),entries.length===1?[undefined]:[10,20]);
    return Response.json({keep:entries.length===1?[0]:[1],notices:[]},{status});
  };
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,fetch,URL});
  async function push(){
    let pending;handlers.push({data:{json:()=>({kind:'test',path:'/#topics'})},waitUntil:p=>pending=p});await pending;
  }
  await push();assert.deepEqual(closed,[]);status=200;await push();assert.deepEqual(closed,[10]);assert.equal(shown.length,2);
});

test('a delivery test echoes its ID only after the browser displays the notification',async()=>{
  const handlers={},posted=[];
  let release,done;
  const shown=new Promise(resolve=>{release=resolve;});
  const self={
    registration:{getNotifications:async()=>[],showNotification:()=>shown},
    clients:{matchAll:async()=>[{postMessage:event=>posted.push(event)}]},
    addEventListener:(name,fn)=>handlers[name]=fn
  };
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL});
  const id='4060e814-9dc0-4df2-8e14-964350180e59';
  handlers.push({data:{json:()=>({kind:'test',path:'/#topics',id})},waitUntil:promise=>done=promise});
  await Promise.resolve();
  assert.equal(posted.length,0);
  release();await done;
  assert.equal(posted.length,1);
  assert.equal(posted[0].kind,'okta-push-test');
  assert.equal(posted[0].id,id);
});

test('a late chat push respects read state while a fresh push keeps its preview and foreground event',async()=>{
  const handlers={},posted=[],shown=[],tray=new Map(),requests=[];
  function display(title,options){
    shown.push({title,...options});
    tray.set(options.tag,{title,...options,close(){tray.delete(options.tag);}});
  }
  const registration={
    showNotification:async(title,options)=>display(title,options),
    getNotifications:async(options)=>[...tray.values()].filter(item=>!options?.tag||item.tag===options.tag)
  };
  const self={registration,addEventListener:(name,fn)=>handlers[name]=fn,
    clients:{matchAll:async()=>[{visibilityState:'visible',postMessage:event=>posted.push(event.seq)}]}};
  let unread=new Set([20]),status=200,malformed=false;
  const env={OKTA_PUSH_PRIVATE_KEY:'synthetic-navigation157'},device={member_id:'reader',endpoint:'https://web.push.apple.com/synthetic-navigation157',p256dh:'B'+'a'.repeat(86),auth:'a'.repeat(22)},proof=await sha256(JSON.stringify([device.endpoint,device.p256dh,device.auth]));
  const fetch=async(url,init)=>{
    assert.equal(url,'/api/activity/notices');
    const request=JSON.parse(init.body),entries=request.events;
    assert.ok(entries.every(e=>e.path.startsWith('/#topics/dm%3Atest?')));assert.ok(entries.length<=100);
    requests.push(entries.map(e=>e.seq));
    const keep=entries.flatMap((e,index)=>unread.has(e.seq)?[index]:[]);
    const notices=[];for(const index of keep){const verified=request.preview!==false&&request.bindingMode==='delivery'&&await validPreviewBinding(env,'reader',proof,entries[index]);notices.push({index,title:verified?'Проверено сервером':'Okta-Desk',body:verified?'Актуальное превью':'Откройте сообщение.',previewVerified:verified});}
    assert.doesNotMatch(init.body,/Текст сообщения/);return Response.json({keep:malformed?[entries.length]:keep,notices},{status});
  };
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,fetch,URL,AbortSignal,crypto:webcrypto,Notification:{permission:'granted'}});
  async function push(seq){
    const payload={kind:'message',category:'direct',seq,path:'/#topics/dm%3Atest?view=direct&message='+seq,
      preview:{sender:'Автор',text:'Текст сообщения'}};
    payload.previewBinding=await previewBinding(env,device,payload);
    let done;handlers.push({data:{json:()=>payload},waitUntil:promise=>done=promise});await done;
  }
  await push(20);await push(21);
  assert.deepEqual(requests,[[20],[21],[20]]);
  assert.deepEqual([...tray.keys()],['okta-chat-20']);assert.deepEqual(posted,[20]);
  assert.equal(tray.get('okta-chat-20').body,'Актуальное превью');assert.equal(tray.get('okta-chat-20').title,'Проверено сервером');
  assert.equal(shown.at(-1).title,'Okta-Desk');assert.equal(shown.at(-1).silent,true);
  assert.doesNotMatch(JSON.stringify(shown.at(-1)),/Автор|Текст сообщения/);

  // A retry of a displayed message that has since been read clears its own tag.
  unread.clear();await push(20);assert.equal(tray.size,0);assert.deepEqual(posted,[20]);
  status=503;await push(22);
  assert.ok(tray.has('okta-chat-22'));assert.deepEqual(posted,[20,22]);
  assert.doesNotMatch(JSON.stringify(shown.at(-1)),/Автор|Текст сообщения/);
  status=200;malformed=true;await push(23);
  assert.ok(tray.has('okta-chat-22'));assert.ok(tray.has('okta-chat-23'));
  assert.doesNotMatch(JSON.stringify(shown.at(-1)),/Автор|Текст сообщения/);
  malformed=false;status=403;await push(24);
  assert.ok(!tray.has('okta-chat-24'));assert.deepEqual(posted,[20,22,23]);
});

test('route subscription catches a hash changed since render, without adding history or scrolling',async t=>{
 const {subscribeRoute,parseRoute}=await import('../src/client/navigation.js');
 const {win,stack}=browser(t,'#overview');const rendered=parseRoute();
 win.history.replaceState(null,'','#materials');const routes=[];
 const stop=subscribeRoute(event=>routes.push({route:parseRoute().name,preserve:event.detail?.preserveScroll}),win);
 assert.equal(rendered.name,'overview');assert.deepEqual(routes,[{route:'materials',preserve:true}]);assert.equal(stack.length,1);
 win.history.replaceState(null,'','#overview');win.dispatchEvent(new Event('hashchange'));assert.equal(routes.at(-1).route,'overview');
 stop();win.dispatchEvent(new Event('hashchange'));assert.equal(routes.length,2);
});
