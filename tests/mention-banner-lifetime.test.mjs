import test from 'node:test';
import assert from 'node:assert/strict';
import {expireMentionBanner} from '../src/client/mention-banner-lifetime.js';
function fixture(t){
 let now=0,id=0,expired=0;const timers=new Map(),doc=new EventTarget(),win=new EventTarget();
 t.mock.method(Date,'now',()=>now);
 win.setTimeout=(fn,delay)=>{timers.set(++id,{fn,at:now+delay});return id;};win.clearTimeout=id=>timers.delete(id);
 const stop=expireMentionBanner(()=>expired++,doc,win);
 return {doc,win,stop,get expired(){return expired;},advance(ms,suspended=false){now+=ms;if(!suspended)for(const [id,timer] of [...timers])if(timer.at<=now){timers.delete(id);timer.fn();}},timers};
}
test('banner expires once at 3500 ms; focus/visibility checks cannot extend its deadline',t=>{
 const f=fixture(t);f.advance(3000);f.doc.dispatchEvent(new Event('visibilitychange'));f.win.dispatchEvent(new Event('focus'));
 f.advance(499);assert.equal(f.expired,0);f.advance(1);assert.equal(f.expired,1);f.advance(10000);f.win.dispatchEvent(new Event('pageshow'));assert.equal(f.expired,1);f.stop();assert.equal(f.timers.size,0);
});
test('a suspended deadline expires on return instead of starting another 3500 ms',t=>{
 const f=fixture(t);f.advance(9000,true);assert.equal(f.expired,0);f.doc.dispatchEvent(new Event('visibilitychange'));assert.equal(f.expired,1);f.stop();
});
test('manual removal or a new message cancels the previous deadline',t=>{
 const f=fixture(t);f.advance(2000);f.stop();f.advance(4000);assert.equal(f.expired,0);assert.equal(f.timers.size,0);
});
