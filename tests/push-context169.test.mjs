import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {resetPushContext,stopDevicePush} from '../src/client/account-device.js';

const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
const message={kind:'mention',seq:11,path:'/#topics/test?region=kmv&message=11',previewBinding:'fixture'};
const read={kind:'okta-chat-read',room:'test',region:'kmv',seq:11};
const reset={kind:'okta-push-reset'};
const fresh={keep:[0],badge:7,notices:[{index:0,title:'Authorized now',body:'PRIVATE',previewVerified:true}]};
const flush=()=>new Promise(resolve=>setImmediate(resolve));

function worker(t,{visible=false,validate=()=>fresh,show,windows,tray=[]}={}){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  const shown=[],posted=[],badges=[],handlers={},requests=[],events=[],permission={permission:'granted'};
  const registration={
    active:{postMessage:data=>events.push(dispatch(data))},
    pushManager:{getSubscription:async()=>null},
    getNotifications:async options=>tray.filter(c=>!c.closed&&(!options?.tag||c.tag===options.tag)),
    showNotification:async(title,options)=>{
      const card={title,...options,closed:0,close(){this.closed++;}};
      shown.push(card);await show?.(card,shown.length);tray.push(card);
    }
  };
  const self={registration,location:{origin:'https://synthetic.invalid'},navigator:{setAppBadge:n=>badges.push(n)},
    clients:{matchAll:async()=>{await windows?.();return [{visibilityState:visible?'visible':'hidden',postMessage:event=>posted.push(event)}];}},
    addEventListener:(name,fn)=>handlers[name]=fn};
  const fetch=async(_url,options)=>{
    const data=JSON.parse(options.body);requests.push(data);
    if(data.preview===false)return Response.json({keep:data.events.map((_,i)=>i),notices:[]});
    const result=validate(requests.length);
    return result instanceof Response?result:{ok:true,status:200,json:()=>result};
  };
  runInNewContext(source,{self,URL,crypto,AbortController,Date,setTimeout,clearTimeout,fetch,Notification:permission});
  function dispatch(data){let job;handlers.message({data,waitUntil:p=>job=p});return job;}
  function push(data=message){let job;handlers.push({data:{json:()=>data},waitUntil:p=>job=p});return job;}
  async function tick(ms){t.mock.timers.tick(ms);await flush();}
  return {push,dispatch,registration,events,shown,posted,badges,requests,tick,permission};
}

for(const [scenario,change,cancel] of [
  ['logout',null,true],['switch',reset,true],['read',read,true],['read through',{...read,seq:12},true],
  ['older read',{...read,seq:10},false],['different room',{...read,room:'other'},false],
  ['different city',{...read,region:'domodedovo'},false],['badge only',{kind:'okta-badge-reset'},false]
])test('4410 ms verified preview with concurrent '+scenario,async t=>{
  const delayed=Promise.withResolvers(),w=worker(t,{validate:()=>delayed.promise});
  const first=w.push(),duplicate=w.push();assert.equal(duplicate,first);
  await flush();assert.equal(w.requests.length,1);await w.tick(4409);
  if(change)await w.dispatch(change);
  else{
    assert(await stopDevicePush({staff_access:true},null,{getRegistration:async()=>w.registration}));
    await Promise.all(w.events);
  }
  await w.tick(1);delayed.resolve(fresh);await flush();await w.tick(175);await first;
  assert.equal(w.requests.length,1);assert.equal(w.shown.length,1);
  assert.equal(w.posted.length,cancel?0:1);assert.deepEqual(w.badges,[]);
  if(cancel){
    assert.equal(w.shown[0].title,'Okta-Desk');assert.equal(w.shown[0].silent,true);
    assert.equal(w.shown[0].closed,1);assert.doesNotMatch(JSON.stringify(w.shown),/PRIVATE|Authorized now/);
  }else assert.equal(w.shown[0].body,'PRIVATE');
});

test('a change during final window enumeration retires the already verified response',async t=>{
  const windows=Promise.withResolvers(),w=worker(t,{windows:()=>windows.promise});
  const job=w.push();await flush();await w.dispatch(read);
  windows.resolve();await flush();await w.tick(175);await job;
  assert.equal(w.posted.length,0);assert.equal(w.shown[0].closed,1);assert.equal(w.shown[0].body,undefined);
});

for(const visible of [true,false])for(const duplicate of [true,false])test('reading during show closes just the old delivery, visible='+visible+', duplicate='+duplicate,async t=>{
  const pending=Promise.withResolvers(),previous={data:{kind:'okta-chat',room:'test',seq:11,path:message.path},close(){this.closed=1;}};
  const w=worker(t,{visible,tray:duplicate?[previous]:[],show:(_card,n)=>n===1?pending.promise:undefined});
  const old=w.push();await flush();assert.equal(w.shown.length,1);assert.equal(w.posted.length,0);
  await w.dispatch(read);
  await w.push({...message,seq:12,path:'/#topics/test?region=kmv&message=12'});
  pending.resolve();await old;
  assert.deepEqual(w.posted.map(e=>e.seq),[12]);assert.deepEqual(w.shown.map(c=>c.closed),[1,0]);
  assert.deepEqual(w.badges,visible?[]:[7]);
});

for(const reason of ['reset','stuck OS'])test('same tag replacement after '+reason+' survives old asynchronous display',async t=>{
  const pending=Promise.withResolvers(),w=worker(t,{show:(_card,n)=>n===1?pending.promise:undefined});
  const old=w.push();await flush();
  if(reason==='reset'){resetPushContext(w.registration);await Promise.all(w.events);}
  else{await w.tick(4500);await old;}
  await w.push();assert.equal(w.shown.length,2);assert.equal(w.shown[0].tag,w.shown[1].tag);
  pending.resolve();await old;await flush();
  assert.deepEqual(w.shown.map(c=>c.closed),[1,0]);assert.equal(w.posted.length,1);assert.deepEqual(w.badges,[7]);
});

test('revoked access retires other pending checks and suppresses retry',async t=>{
  const pending=Promise.withResolvers(),w=worker(t,{validate:n=>n===1?pending.promise:new Response(null,{status:403})});
  const old=w.push();await flush();
  const newer=w.push({...message,seq:12,path:'/#topics/test?region=kmv&message=12'});await flush();
  pending.reject(Error('transport'));await flush();await w.tick(175);await Promise.all([old,newer]);
  assert.equal(w.requests.length,2);assert.equal(w.posted.length,0);assert.deepEqual(w.badges,[]);
  assert.ok(w.shown.every(c=>c.closed===1&&c.silent&&c.body===undefined));
});

test('a permission change during validation cannot publish a previously allowed preview',async t=>{
  const delayed=Promise.withResolvers(),w=worker(t,{validate:()=>delayed.promise});
  const old=w.push();await flush();w.permission.permission='denied';delayed.resolve(fresh);
  await flush();await w.tick(175);await old;
  assert.equal(w.requests.length,1);assert.equal(w.posted.length,0);assert.deepEqual(w.badges,[]);
  assert.doesNotMatch(JSON.stringify(w.shown),/PRIVATE|Authorized now/);
});

const bulletin={...message,category:'news',path:'/#topics/announcements?region=both&message=11'};
const readNews={...read,room:'announcements'};
for(const region of ['kmv','domodedovo','global'])for(const kind of ['message','mention'])for(const visible of [false,true]){
  test('shared news '+kind+' read in '+region+' while checking preview, visible='+visible,async t=>{
    const delayed=Promise.withResolvers(),w=worker(t,{validate:()=>delayed.promise,visible});
    const job=w.push({...bulletin,kind});
    await flush();await w.tick(4409);await w.dispatch({...readNews,region});
    await w.tick(1);delayed.resolve(fresh);await flush();await w.tick(175);await job;
    assert.equal(w.requests.length,1);assert.equal(w.shown.length,1);
    assert.equal(w.posted.length,0);assert.deepEqual(w.badges,[]);
    assert.equal(w.shown[0].closed,1);assert.equal(w.shown[0].silent,true);
    assert.doesNotMatch(JSON.stringify(w.shown),/PRIVATE|Authorized now/);
  });
}

test('the lead mirror clears only marked shared bulletins through the read sequence',async t=>{
  const data={kind:'okta-chat',room:'announcements',seq:11,path:bulletin.path};
  const tray=[{}, {category:'message'}, {category:'news',path:bulletin.path+'2'},
    {category:'news',room:'other',path:bulletin.path.replace('announcements','other')},
    {category:'news',path:bulletin.path.replace('both','domodedovo')}, {event:bulletin}
  ].map(fields=>({data:{...data,...fields},closed:0,close(){this.closed++;}}));
  const w=worker(t,{tray});
  await w.push(bulletin);
  const card=w.shown[0];assert.equal(card.data.category,'news');assert.equal(card.data.event.category,'news');
  await w.dispatch({...readNews,seq:10});
  await w.dispatch({...readNews,region:'both'});
  await w.dispatch({...readNews,room:'other'});
  assert.ok(tray.every(c=>!c.closed));
  await w.dispatch({...readNews,region:'global'});
  assert.deepEqual(tray.map(c=>c.closed),[0,0,0,0,0,1,1]);
});
