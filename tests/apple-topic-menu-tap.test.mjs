import test from 'node:test';
import assert from 'node:assert/strict';
import {watchAppleTopicMenuTap} from '../src/client/apple-topic-menu-tap.js';
function fixture(){
 const surfaceListeners=new Map(),docListeners=new Map(),windowListeners=new Map(),viewportListeners=new Map();
 const events=map=>({addEventListener:(type,fn,options)=>map.set(type,{fn,options}),removeEventListener:type=>map.delete(type)});
 let calls=0,closes=0,busy=false,under,at=0;
 const button={isConnected:true,disabled:false,getAttribute:()=>null,contains:el=>el===button,closest:()=>button,click:()=>calls++};
 const win={...events(windowListeners),visualViewport:events(viewportListeners)};
 const doc={...events(docListeners),defaultView:win,elementFromPoint:()=>under};
 const surface={...events(surfaceListeners),ownerDocument:doc,isConnected:true,contains:el=>el===surface||el===button};
 const stop=watchAppleTopicMenuTap(surface,{available:()=>!busy,backdrop:()=>closes++});
 const finger={identifier:1,clientX:20,clientY:20};under=button;
 function fire(type,{target=button,touches=type==='touchend'?[]:[finger],changedTouches=[finger],cancelable=true,timeStamp=at++,defaultPrevented=false}={}){
  const event={target,touches,changedTouches,cancelable,timeStamp,defaultPrevented,preventDefault(){assert(cancelable);this.defaultPrevented=true;},stopPropagation(){}};
  surfaceListeners.get(type)?.fn(event);return event;
 }
 return {surfaceListeners,docListeners,windowListeners,viewportListeners,button,surface,finger,fire,stop,
  counts:()=>[calls,closes],busy:value=>busy=value,hit:value=>under=value};
}
test('native nonpassive menu touchend invokes the existing action once and consumes compatibility click',()=>{
 const f=fixture();assert.equal(f.surfaceListeners.get('touchend').options.passive,false);
 f.fire('touchend');assert.deepEqual(f.counts(),[0,0]);
 f.fire('touchstart');assert(f.fire('touchend').defaultPrevented);f.fire('touchend');assert.deepEqual(f.counts(),[1,0]);
 f.hit(f.surface);f.fire('touchstart',{target:f.surface});assert(f.fire('touchend',{target:f.surface}).defaultPrevented);assert.deepEqual(f.counts(),[1,1]);
 f.stop();assert.equal(f.surfaceListeners.size+f.docListeners.size+f.windowListeners.size+f.viewportListeners.size,0);
});
test('multi-touch, scroll, viewport changes, cancelled or long taps and changed targets never execute commands',()=>{
 for(const invalid of ['move','pinch','cancel','scroll','resize','orientationchange','blur','pagehide','keydown','viewport','target','long','uncancelable','finger','busy','disabled']){
  const f=fixture();f.fire('touchstart',{timeStamp:0});let end={timeStamp:50};
  if(invalid==='move'){f.fire('touchmove',{touches:[{...f.finger,clientX:45}]});}
  if(invalid==='pinch')f.fire('touchstart',{touches:[f.finger,{...f.finger,identifier:2}]});
  if(invalid==='cancel')f.fire('touchcancel');
  if(invalid==='scroll')f.docListeners.get('scroll').fn();
  if(f.windowListeners.has(invalid))f.windowListeners.get(invalid).fn();
  if(invalid==='viewport')f.viewportListeners.get('resize').fn();
  if(invalid==='target')f.hit(f.surface);
  if(invalid==='long')end.timeStamp=450;
  if(invalid==='uncancelable')end.cancelable=false;
  if(invalid==='finger')end.changedTouches=[{...f.finger,identifier:2}];
  if(invalid==='busy')f.busy(true);
  if(invalid==='disabled')f.button.disabled=true;
  assert.equal(f.fire('touchend',end).defaultPrevented,false,invalid);assert.deepEqual(f.counts(),[0,0],invalid);f.stop();
 }
});
test('busy and disabled actions reject a new tap, and the next fresh tap works immediately',()=>{
 const f=fixture();
 f.busy(true);f.fire('touchstart');f.busy(false);f.fire('touchend');assert.deepEqual(f.counts(),[0,0]);
 f.button.disabled=true;f.fire('touchstart');f.button.disabled=false;f.fire('touchend');assert.deepEqual(f.counts(),[0,0]);
 f.fire('touchstart');f.fire('touchend');assert.deepEqual(f.counts(),[1,0]);f.stop();
});
