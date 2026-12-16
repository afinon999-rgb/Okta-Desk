import test from 'node:test';
import assert from 'node:assert/strict';
import {guardTopicGesture,releaseTopicGesture} from '../src/client/topic-gesture-guard.js';
test('topic menu swallows the released gesture until a fresh input',()=>{
  const listeners=new Map();
  globalThis.document={addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:(type,fn)=>{if(listeners.get(type)===fn)listeners.delete(type);}};
  const row={contains:target=>target===row};
  for(const fresh of ['pointerdown','touchstart','keydown']){
    guardTopicGesture(row);
    for(const target of [row,{closest:selector=>{assert.equal(selector,'.scrim');return {querySelector:()=>true};}}])for(const cancelable of [true,false])for(const type of ['touchend','mousedown','mouseup','click']){
      let stopped=false,prevented=false;
      listeners.get(type)({type,target,cancelable,detail:1,preventDefault(){prevented=true;},stopImmediatePropagation(){stopped=true;}});
      assert.equal(stopped,true);assert.equal(prevented,cancelable);
    }
    for(const type of ['touchend','mousedown','mouseup']){
      let blocked=false;listeners.get(type)({type,target:row,cancelable:false,detail:0,stopImmediatePropagation(){blocked=true;}});assert.equal(blocked,true);
    }
    let stopped=false;
    listeners.get('click')({type:'click',target:row,detail:0,stopImmediatePropagation(){stopped=true;}});
    assert.equal(stopped,false);
    listeners.get(fresh)();assert.equal(listeners.size,0);
  }
  guardTopicGesture(row);releaseTopicGesture();assert.equal(listeners.size,0);
  delete globalThis.document;
});
