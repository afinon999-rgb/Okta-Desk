import test from 'node:test';
import assert from 'node:assert/strict';
import {watchLongPressGuard} from '../src/client/long-press-guard.js';

function fixture(coarse=true){
  const listeners=new Map();
  const doc={
    addEventListener(type,callback,options){listeners.set(type,{callback,options});},
    removeEventListener(type,callback,capture){if(listeners.get(type)?.callback===callback&&capture===true)listeners.delete(type);}
  };
  const win={matchMedia:query=>({matches:coarse&&query==='(pointer:coarse)'})};
  const stop=watchLongPressGuard(doc,win);
  function fire(type,target={},cancelable=true){
    let prevented=false,downstream=false;
    const event={target,cancelable,preventDefault(){if(cancelable)prevented=true;}};
    listeners.get(type)?.callback(event);
    // This models the application's own handler later in the propagation path.
    if(type==='contextmenu')downstream=true;
    return {prevented,downstream};
  }
  return {listeners,fire,stop};
}

test('coarse-pointer selection menus are cancelled without blocking app long-press menus',()=>{
  const {listeners,fire,stop}=fixture();
  assert.equal(listeners.get('contextmenu').options.capture,true);
  assert.equal(listeners.get('selectstart').options.passive,false);
  for(const type of ['contextmenu','selectstart'])assert(fire(type).prevented,type);
  const held=fire('contextmenu');assert(held.downstream);assert(held.prevented);
  const editable={closest:selector=>selector.includes('textarea')?{}:null};
  for(const type of ['contextmenu','selectstart'])assert(!fire(type,editable).prevented,type);
  assert(!fire('contextmenu',{},false).prevented);
  stop();assert.equal(listeners.size,0);
});

test('desktop selection and context menus stay native',()=>{
  const {fire,stop}=fixture(false);
  assert(!fire('contextmenu').prevented);assert(!fire('selectstart').prevented);stop();
});
