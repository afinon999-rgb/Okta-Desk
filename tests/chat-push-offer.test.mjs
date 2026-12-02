import test from 'node:test';
import assert from 'node:assert/strict';
import {forgetPushChoice,mayOfferPush,offerKey,rememberPushChoice} from '../src/client/chat-push-offer.js';
import {discardSubscription,enableDevice} from '../src/client/push-subscription.js';

test('offer suppression survives returning to the workspace and manual opt-out stays local to this employee',()=>{
  const storage=new Map(),device={localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}};
  const id='push-owner-fixture',now=1000000;
  assert(mayOfferPush(id,device,now));
  rememberPushChoice(id,false,device,now);
  forgetPushChoice(id);
  assert(!mayOfferPush(id,device,now+2*86400000));
  assert(!mayOfferPush(id,device,now+31*86400000));assert(mayOfferPush('another-user',device,now));
  rememberPushChoice(id,true,device,now);forgetPushChoice(id);
  assert(!mayOfferPush(id,device,now+365*86400000));
  assert.deepEqual([...storage.keys()],[offerKey(id)]);
});

test('a user-initiated enrollment reissues one conflicting subscription, without claiming another account or invalidating a newer key',async()=>{
  const config={publicKey:'AQID'},calls=[];
  const make=(suffix,auth=suffix)=>({toJSON:()=>({endpoint:'https://push.test/'+suffix,keys:{p256dh:suffix,auth}}),
    unsubscribe:async()=>{calls.push('unsubscribe-'+suffix);return true;}});
  const old=make('old'),replacement=make('new');
  let current=old;
  const reg={pushManager:{getSubscription:async()=>current,subscribe:async()=>{calls.push('subscribe');return current=replacement;}}};
  async function bind(path,body){
    assert.equal(body.mode,'enable');assert.equal(body.scope,'mentions');
    if(body.subscription.endpoint.endsWith('old'))throw Object.assign(Error('conflict'),{status:409});
    return {enabled:true};
  }
  assert.deepEqual(await enableDevice(reg,config,'mentions',bind,()=>true),{enabled:true});
  assert.deepEqual(calls,['unsubscribe-old','subscribe']);
  assert.equal(await discardSubscription(reg,old,()=>true),false);
  current=make('old','rotated');
  assert.equal(await discardSubscription(reg,old,()=>true),false);
  assert.equal(await discardSubscription(reg,current,()=>false),false);
  assert.deepEqual(calls,['unsubscribe-old','subscribe']);
});
