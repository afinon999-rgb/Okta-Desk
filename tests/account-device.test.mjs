import test from 'node:test';
import assert from 'node:assert/strict';
import {clearDeviceData,stopDevicePush} from '../src/client/account-device.js';
import {draftKey,editDraft,readDraft} from '../src/client/drafts.js';
function storage(initial){
  const items=new Map(initial.map(key=>[key,'value']));
  return {get length(){return items.size;},key:i=>Array.from(items.keys())[i],getItem:key=>items.get(key)??null,removeItem:key=>items.delete(key)};
}
test('removal clears only this employee’s local receipts, cached drafts, alarms and work context',()=>{
  const id='mail:alice',chat=draftKey(id,'bar','kmv'),other=draftKey(id+'2','bar');
  editDraft(chat,{text:'Мой черновик'});editDraft(other,{text:'Чужой черновик'});
  const device={localStorage:storage(['okta-letters/'+id,'okta-letters/'+id+'2','smena.alarm.'+id+'.seen']),sessionStorage:storage([chat,other,'okta-task-venue/'+id,'okta-chat-alert/'+id+'/fest'])};
  clearDeviceData(id,device);
  assert.equal(device.localStorage.length,1);assert.equal(device.localStorage.getItem('okta-letters/'+id+'2'),'value');
  assert.equal(device.sessionStorage.length,1);assert.equal(device.sessionStorage.getItem(other),'value');assert.equal(readDraft(chat).text,'');assert.equal(readDraft(other).text,'Чужой черновик');
});
test('latest device subscription is unbound on logout, while denied, missing or stalled push does not block sign-out',async()=>{
  let posted=null,unsubscribed=0,closed=0;
  const sub={toJSON:()=>({endpoint:'installation-one'}),unsubscribe:async()=>{unsubscribed++;throw Error();}};
  const reg={getNotifications:async()=>[{close(){closed++;}}],pushManager:{getSubscription:async()=>sub}};
  const sw={getRegistration:async()=>reg};
  assert.equal(await stopDevicePush({staff_access:true},async value=>{posted=value;},sw),true);
  assert.deepEqual(posted,{endpoint:'installation-one'});assert.equal(unsubscribed,1);assert.equal(closed,1);
  assert.equal(await stopDevicePush({staff_access:false},()=>assert.fail(),sw),false);
  let finish;const late={getRegistration:()=>new Promise(resolve=>{finish=resolve;})};
  assert.equal(await stopDevicePush({staff_access:true},()=>assert.fail(),late,2),false);
  finish(reg);await Promise.resolve();assert.equal(unsubscribed,2);
  assert.equal(await stopDevicePush({},null,{getRegistration(){throw Error();}}),false);
});

test('logout waits for shown notification cleanup without extending the bounded stall',async()=>{
  let release,started,closed=0;
  const reading=new Promise(resolve=>{started=resolve;});
  const notices=new Promise(resolve=>{release=()=>resolve([{close(){closed++;}}]);});
  const reg={getNotifications:()=>{started();return notices;},pushManager:{getSubscription:async()=>null}};
  const pending=stopDevicePush({staff_access:true},null,{getRegistration:async()=>reg},1000);
  await reading;
  assert.equal(await Promise.race([pending.then(()=> 'settled'),new Promise(resolve=>setTimeout(()=>resolve('pending'),0))]),'pending');
  release();assert.equal(await pending,true);assert.equal(closed,1);
  const stalled={getNotifications:()=>new Promise(()=>{}),pushManager:{getSubscription:async()=>null}};
  assert.equal(await stopDevicePush({staff_access:true},null,{getRegistration:async()=>stalled},2),false);
});
