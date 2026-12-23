import test from 'node:test';
import assert from 'node:assert/strict';
import {providerRetryAt,nextChatRetry,chatRetryLife} from '../src/server/push-retry.js';

test('provider Retry-After accepts seconds and HTTP dates; 429 has a sixty second floor and bad values use backoff',t=>{
  const now=Date.UTC(2030,0,1);
  for(const [status,header,delay] of [[429,'0',60000],[429,'-1',60000],[429,'invalid',60000],[429,' 120 ',120000],[503,'2',30000],[503,'invalid',30000],[503,new Date(now-60000).toUTCString(),30000],[503,new Date(now+180000).toUTCString(),180000]]){
    const response=new Response(null,{status,headers:{'Retry-After':header}});
    assert.equal(providerRetryAt(response,now),now+delay,header);
  }
  t.mock.method(Math,'random',()=>0);
  assert.equal(nextChatRetry(now,providerRetryAt(new Response(null,{status:429}),now),0,now+chatRetryLife),now+60000);
  assert.equal(nextChatRetry(now,providerRetryAt(new Response(null,{status:503,headers:{'Retry-After':'999999999'}}),now),0,now+chatRetryLife),null);
  assert.equal(nextChatRetry(now,providerRetryAt(new Response(null,{status:429,headers:{'Retry-After':'9'.repeat(400)}}),now),0,now+chatRetryLife),null);
  assert.equal(nextChatRetry(now,now,6,now+chatRetryLife),null);
  assert.equal(nextChatRetry(now,now,5,now+chatRetryLife),now+900000);
});
test('backoff grows after each rejection and positive jitter never precedes Retry-After',t=>{
  t.mock.method(Math,'random',()=>.5);const now=100000;
  assert.equal(nextChatRetry(now,now,0,now+chatRetryLife),now+33000);
  assert.equal(nextChatRetry(now,now,1,now+chatRetryLife),now+66000);
  assert.equal(nextChatRetry(now,now+120000,1,now+chatRetryLife),now+120000);
});
