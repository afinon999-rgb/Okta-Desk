import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {enableDevice,matchesPushKey,notificationWorker} from '../src/client/push-subscription.js';

test('notification setup reuses an active worker and waits for activation on first opt-in',async()=>{
  const active={active:{}},registrations=[];
  let existing,activate;
  const container={
    getRegistration:async()=>existing,
    register:async url=>{registrations.push(url);},
    ready:new Promise(resolve=>{activate=resolve;})
  };
  const first=notificationWorker(container);
  activate(active);
  assert.equal(await first,active);
  existing=active;
  assert.equal(await notificationWorker(container),active);
  assert.deepEqual(registrations,['/sw.js']);
});

function worker(visibility=[],show=async()=>{}){
  const handlers={},posted=[],displayed=[],opened=[];
  const origin='https://desk.test';
  const clients=visibility.map(visibilityState=>({url:origin,visibilityState,
    postMessage:m=>posted.push(m),focus:async()=>{},navigate:async url=>opened.push(url)}));
  const self={location:{origin},addEventListener:(kind,handler)=>handlers[kind]=handler,
    clients:{matchAll:async()=>clients,openWindow:async url=>opened.push(url)},
    registration:{showNotification:async(title,options)=>{await show();displayed.push({title,...options});}}};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL});
  function dispatch(handler,properties){
    let completion;
    handler({...properties,waitUntil:job=>{completion=job;}});
    return completion;
  }
  return {displayed,posted,opened,push:m=>dispatch(handlers.push,{data:{json:()=>m}}),
    click:path=>dispatch(handlers.notificationclick,{notification:{data:{path},close(){}}})};
}
test('news and personal pushes request the system sound on hidden or closed devices and open the exact message',async()=>{
  for(const category of ['news','direct']){
    const topic=category==='news'?'announcements':'dm:room';
    const path='/#topics/'+encodeURIComponent(topic)+'?'+(category==='news'?'region=kmv':'view=direct')+'&message=71';
    const msg={kind:'message',category,seq:71,path,author:'PRIVATE_PERSON',body:'PRIVATE_CHAT'};
    for(const states of [[],['hidden'],['hidden','visible']]){
      const client=worker(states);await client.push(msg);
      const notice=client.displayed[0];assert.match(notice.title,category==='news'?/Новость/:/Личное/);
      assert.equal(notice.silent,states.includes('visible'));assert.doesNotMatch(JSON.stringify(notice),/PRIVATE_/);
      for(const ping of client.posted)assert.deepEqual({...ping},{kind:'okta-chat',category,room:topic,seq:71,...!states.includes('visible')&&{systemSound:true}});
      await client.click(notice.data.path);assert.deepEqual(client.opened,['https://desk.test'+path]);
    }
  }
});
test('device test distinguishes provider acceptance from a displayed system notification and ignores unrelated paths',async()=>{
  const testNotice={kind:'test',path:'/#topics'};
  const fail=worker(['visible'],async()=>{throw Error('OS permission revoked');});
  await assert.rejects(fail.push(testNotice));assert.equal(fail.posted.length,0);
  const client=worker(['visible']);await client.push(testNotice);
  assert.equal(client.displayed[0].silent,false);assert.deepEqual({...client.posted[0]},{kind:'okta-push-test'});
  assert.equal(client.push({...testNotice,path:'https://example.test'}),undefined);
  assert.equal(client.push({kind:'message',seq:2,path:'/#tasks/hi'}),undefined);
  await client.click('https://example.test');assert.equal(client.opened.length,0);
});
test('re-enrollment rotates an obsolete browser key, keeps existing valid subscriptions and stops after an account switch',async()=>{
  const key=Buffer.from([1,2,3,4]),publicKey=key.toString('base64url'),config={publicKey};
  const existing=bytes=>({options:{applicationServerKey:new Uint8Array(bytes).buffer},toJSON:()=>({endpoint:'https://test.invalid'})});
  const valid=existing(key),old=existing([9,9,9]);
  assert.equal(matchesPushKey(valid,publicKey),true);assert.equal(matchesPushKey(old,publicKey),false);
  for(const previous of [valid,old,null]){
    const events=[];const manager={getSubscription:async()=>previous,subscribe:async options=>{
      assert.equal(options.userVisibleOnly,true);assert.deepEqual([...options.applicationServerKey],[...key]);events.push('subscribe');return valid;
    }};
    old.unsubscribe=async()=>{events.push('unsubscribe');return true;};
    const request=async(path,body)=>{assert.equal(path,'push/device');events.push(body.mode);if(body.mode==='enable')assert.equal(body.scope,'mentions');return {enabled:body.mode==='enable'};};
    assert.deepEqual(await enableDevice({pushManager:manager},config,'mentions',request,()=>true),{enabled:true});
    assert.deepEqual(events,previous===valid?['enable']:previous===old?['remove','unsubscribe','subscribe','enable']:['subscribe','enable']);
    events.length=0;await enableDevice({pushManager:manager},config,'all',request,()=>false);assert.deepEqual(events,[]);
  }
});


test('poker pushes carry only the table deep link, ring visibly in-app and use the system sound when hidden',async()=>{
  const path='/#poker?table=3',message={kind:'poker-invite',path,table:3};
  for(const states of [[],['hidden'],['visible']]){
    const client=worker(states);await client.push(message);
    assert.equal(client.displayed.length,1);
    const notice=client.displayed[0];
    assert.equal(notice.title,'Приглашение в покер');
    assert.equal(notice.body,'Коллега приглашает вас за стол 3.');
    assert.equal(notice.tag,'okta-poker-invite-3');assert.equal(notice.renotify,true);
    assert.equal(notice.silent,states.includes('visible'));assert.equal(notice.data.path,path);
    assert.deepEqual(client.posted.map(event=>({...event})),states.length?[{kind:'okta-poker-invite',table:3}]:[]);
    assert(!('author' in notice)&&!('body' in message));
    await client.click(path);assert.deepEqual(client.opened,['https://desk.test'+path]);
  }
  const invalid=worker([]);assert.equal(invalid.push({...message,path:'/#poker?table=2'}),undefined);
  assert.equal(invalid.displayed.length,0);
});
