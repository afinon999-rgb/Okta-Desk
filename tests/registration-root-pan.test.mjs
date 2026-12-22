import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('registration restores only vertical document pan after editing, including a settled frame with unchanged dimensions',()=>{
 const frames=[],timers=[],events=new Map(),styles=new Map(),scrolls=[];
 let editing=false,screen=true;
 const root={clientWidth:820,clientHeight:1052,style:{setProperty:(key,value)=>styles.set(key,value)},toggleAttribute:()=>{}};
 const doc={documentElement:root,activeElement:{matches:()=>editing},querySelector:()=>screen?{}:null,
  addEventListener:(name,fn)=>events.set(name,fn)};
 const viewport={height:1052,offsetTop:0,scale:1,addEventListener:(name,fn)=>events.set(name,fn)};
 const win={innerHeight:1052,visualViewport:viewport,scrollY:0,scrollX:9,addEventListener:()=>{},scrollTo:(x,y)=>{scrolls.push([x,y]);win.scrollY=y;}};
 const source=readFileSync(new URL('../src/client/viewport.js',import.meta.url),'utf8').replace("import { useLayoutEffect } from 'react';",'').replace('export function','function');
 vm.runInNewContext(source+'\nuseMobileViewport();',{document:doc,window:win,useLayoutEffect:fn=>fn(),performance:{now:()=>0},
  requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},setTimeout:(fn,delay)=>{timers.push({fn,delay});return timers.length;},clearTimeout:()=>{}});
 function measure(type='resize'){events.get(type)({type});while(frames.length)frames.shift()();}
 function negative(){win.scrollY=15;measure();assert.equal(win.scrollY,15);}
 editing=true;negative();editing=false;
 viewport.scale=1.25;viewport.height=1052/1.25;negative();viewport.scale=1;viewport.height=715;negative();
 viewport.height=1052;viewport.offsetTop=12;negative();viewport.offsetTop=0;screen=false;negative();
 screen=true;measure();assert.equal(win.scrollY,0);assert.deepEqual(scrolls,[[9,0]]);
 assert.equal(styles.get('--visible-top'),'0px');assert.equal(styles.get('--visible-height'),'1052px');
 // The existing 450ms retry also repairs a pan introduced after the immediate frame.
 measure('focusout');win.scrollY=15;const settled=timers.at(-1);assert.equal(settled.delay,450);settled.fn();while(frames.length)frames.shift()();
 assert.equal(win.scrollY,0);assert.deepEqual(scrolls.at(-1),[9,0]);
});
