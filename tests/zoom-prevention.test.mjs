import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {watchZoomPrevention} from '../src/client/zoom-prevention.js';

function touch(type,count,cancelable=true){
  const event=new Event(type,{cancelable});event.touches=Array.from({length:count},()=>({}));return event;
}

test('multi-touch zoom is cancelled without claiming one-finger gestures',()=>{
  const doc=new EventTarget(),stop=watchZoomPrevention(doc);
  const scroll=touch('touchmove',1);doc.dispatchEvent(scroll);assert.equal(scroll.defaultPrevented,false);
  const tap=touch('touchstart',1);doc.dispatchEvent(tap);assert.equal(tap.defaultPrevented,false);
  for(const type of ['touchstart','touchmove']){
    const pinch=touch(type,2);doc.dispatchEvent(pinch);assert.equal(pinch.defaultPrevented,true);
  }
  for(const type of ['gesturestart','gesturechange','gestureend']){
    const event=new Event(type,{cancelable:true});doc.dispatchEvent(event);assert.equal(event.defaultPrevented,true);
  }
  const passive=touch('touchmove',2,false);doc.dispatchEvent(passive);assert.equal(passive.defaultPrevented,false);
  stop();const after=touch('touchmove',2);doc.dispatchEvent(after);assert.equal(after.defaultPrevented,false);
});

test('viewport metadata does not reintroduce the iPad keyboard scroll regression',()=>{
  const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
  const viewport=html.match(/<meta name="viewport" content="([^"]+)"\/>/)?.[1];
  assert.ok(viewport);
  assert.doesNotMatch(viewport,/(?:maximum-scale|user-scalable)/);
});
