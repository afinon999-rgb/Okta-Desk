import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../src/client/viewport.js',import.meta.url),'utf8')
 .replace("import { useLayoutEffect } from 'react';",'').replace('export function','function');
function fixture({width=393,height=852,installed=true,agent='iPhone Safari',supportsCallout=true,platform='',maxTouchPoints=0}={}){
 const timers=new Map(),frames=new Map(),styles=new Map(),attrs=new Map(),docEvents=new Map(),winEvents=new Map(),viewEvents=new Map();
 const state={now:0,available:height,visible:height,reads:0,disconnected:false,observer:null};let sequence=0,cleanup;
 const listen=map=>({addEventListener:(name,fn)=>map.set(name,fn),removeEventListener:name=>map.delete(name)});
 const body={kind:'body',isConnected:true,matches:()=>false};
 const root={clientWidth:width,clientHeight:height,append(){},style:{setProperty:(key,value)=>styles.set(key,value),removeProperty:key=>styles.delete(key)},
  toggleAttribute:(key,value)=>value?attrs.set(key,true):attrs.delete(key),removeAttribute:key=>attrs.delete(key)};
 const edge={setAttribute(){},getBoundingClientRect:()=>({height:state.available}),remove(){}};
 const viewport={get height(){state.reads++;return state.visible;},scale:1,offsetTop:0,offsetLeft:0,width,...listen(viewEvents)};
 const document={documentElement:root,body,hidden:false,activeElement:body,createElement:()=>edge,querySelector:()=>null,...listen(docEvents)};
 const window={navigator:{userAgent:agent,standalone:installed,platform,maxTouchPoints},CSS:{supports:()=>supportsCallout},matchMedia:()=>({matches:installed}),
  innerHeight:height,screen:{width,height},getComputedStyle:()=>({paddingTop:'0px'}),visualViewport:viewport,...listen(winEvents),
  MutationObserver:class{constructor(fn){state.observer=fn;}observe(){}disconnect(){state.disconnected=true;}}};
 const runFrames=()=>{let calls=0;while(frames.size){assert(++calls<30);const [id,fn]=frames.entries().next().value;frames.delete(id);fn();}};
 const tick=ms=>{const end=state.now+ms;let calls=0;while(true){const next=[...timers].filter(([,timer])=>timer.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;
  assert(++calls<200,'bounded timer execution');state.now=next[1].at;timers.delete(next[0]);next[1].fn();runFrames();}state.now=end;runFrames();};
 vm.runInNewContext(source+'\nuseMobileViewport();',{document,window,useLayoutEffect:fn=>{cleanup=fn();},performance:{now:()=>state.now},
  requestAnimationFrame:fn=>{frames.set(++sequence,fn);return sequence;},cancelAnimationFrame:id=>frames.delete(id),
  setTimeout:(fn,delay)=>{timers.set(++sequence,{fn,at:state.now+delay});return sequence;},clearTimeout:id=>timers.delete(id)});
 const fire=(type,target=docEvents)=>{target.get(type)?.({type});runFrames();};
 const focus=(kind='input')=>{document.activeElement={kind,isConnected:true,closest:()=>null,
  matches:selector=>selector.startsWith('.chat-tools')?kind==='chat':selector.includes('input')&&['input','chat'].includes(kind)};fire('focusin');};
 const resize=visible=>{state.visible=visible;fire('resize',viewEvents);};
 return {state,styles,attrs,timers,frames,document,root,viewport,tick,fire,focus,resize,show:()=>fire('pageshow',winEvents),
  blur(){document.activeElement=body;fire('focusout');},
  remove(){document.activeElement.isConnected=false;document.activeElement=body;state.observer?.([]);runFrames();},
  stop(){cleanup();assert.equal(timers.size,0);assert.equal(frames.size,0);}};
}
for(const [width,height] of [[375,812],[393,852]])test(`issue 135: late positive viewport restoration without resize recovers ${width}x${height}`,()=>{
 const f=fixture({width,height});f.focus('chat');f.resize(height-325);f.tick(650);
 f.blur();f.show();f.tick(650);
 assert.equal(f.styles.get('--visible-height'),`${height-325}px`);assert(f.attrs.has('data-viewport-pan'));
 f.state.visible=height;f.tick(350);
 assert.equal(f.styles.get('--visible-height'),`${height}px`);assert(!f.attrs.has('data-viewport-pan'));assert.equal(f.timers.size,0);f.stop();
});
test('removing a focused form after the old settle window expires starts a bounded recovery without focusout',()=>{
 const f=fixture();f.focus();f.resize(527);f.tick(5000);assert.equal(f.timers.size,0);
 f.remove();f.tick(650);f.state.visible=852;f.tick(350);
 assert.equal(f.styles.get('--visible-height'),'852px');assert(!f.attrs.has('data-viewport-pan'));f.stop();assert(f.state.disconnected);
});
test('a real keyboard survives blur, combobox, panning and exhaustion without endless polling',()=>{
 const f=fixture();f.focus();f.resize(527);f.blur();f.focus('combobox');f.viewport.offsetTop=20;
 f.tick(5000);assert(f.attrs.has('data-viewport-pan'));assert.equal(f.styles.get('--visible-height'),'527px');
 assert.equal(f.styles.get('--visible-top'),'20px');assert.equal(f.timers.size,0);assert(f.state.reads<30);
 const reads=f.state.reads;f.tick(30000);assert.equal(f.state.reads,reads);f.stop();
});
test('background and unmount cancel recovery timers, while foreground starts fresh bounded measurements',()=>{
 const f=fixture();f.focus();f.resize(527);assert(f.timers.size>0);
 f.document.hidden=true;f.fire('visibilitychange');assert.equal(f.timers.size,0);const reads=f.state.reads;f.tick(5000);assert.equal(f.state.reads,reads);
 f.document.hidden=false;f.fire('visibilitychange');f.tick(650);f.state.visible=852;f.tick(350);
 assert.equal(f.styles.get('--visible-height'),'852px');f.focus();f.resize(527);f.stop();assert(f.state.disconnected);
 const after=f.state.reads;f.tick(5000);assert.equal(f.state.reads,after);
});
test('zero and zoomed keyboard reports keep the existing geometry until actual viewport restoration',()=>{
 const f=fixture();f.focus();f.resize(527);f.resize(0);f.tick(650);assert.equal(f.styles.get('--visible-height'),'527px');
 f.state.visible=852;f.tick(350);assert.equal(f.styles.get('--visible-height'),'852px');
 f.viewport.scale=1.25;f.resize(527/1.25);f.blur();f.tick(650);assert(f.attrs.has('data-viewport-pan'));
 f.state.visible=852/1.25;f.tick(350);assert(!f.attrs.has('data-viewport-pan'));assert.equal(f.styles.get('--visible-height'),'681px');f.viewport.scale=1;f.resize(852);assert.equal(f.styles.get('--visible-height'),'852px');f.stop();
});
test('Android and installed iPad retain their existing positive-height single retry',()=>{
 for(const [installed,agent] of [[false,'Android Chrome'],[true,'iPad Safari']]){
  const f=fixture({installed,agent});f.focus();f.resize(527);f.blur();f.tick(650);assert.equal(f.timers.size,0);
  f.state.visible=852;f.tick(350);assert.equal(f.styles.get('--visible-height'),'527px');f.resize(852);assert.equal(f.styles.get('--visible-height'),'852px');f.stop();
 }
});
test('unrelated DOM mutations do not extend the settle budget of a connected field',()=>{
 const f=fixture();f.focus();f.resize(527);
 for(let i=0;i<50;i++){f.state.observer?.([]);f.tick(100);}
 assert.equal(f.timers.size,0);assert(f.state.reads<25);f.stop();
});
test('expiry stops reads without clearing keyboard; a new pageshow measures the factual available height',()=>{
 const f=fixture();f.focus();f.resize(527);f.tick(3100);assert.equal(f.timers.size,0);
 const reads=f.state.reads;f.state.visible=852;f.tick(1000);
 assert.equal(f.state.reads,reads);assert.equal(f.styles.get('--visible-height'),'527px');assert(f.attrs.has('data-viewport-pan'));
 f.show();assert.equal(f.styles.get('--visible-height'),'852px');assert(!f.attrs.has('data-viewport-pan'));assert.equal(f.timers.size,0);f.stop();
});
test('a measured orientation change uses its real CSS edge and cancels keyboard retries',()=>{
 const f=fixture();f.focus('chat');f.resize(527);f.tick(650);
 f.root.clientWidth=852;f.root.clientHeight=393;f.state.available=393;f.resize(393);
 assert.equal(f.styles.get('--visible-height'),'393px');assert(!f.attrs.has('data-viewport-pan'));assert.equal(f.timers.size,0);f.stop();
});

for(const installed of [false,true])for(const finish of ['blur','remove'])
 test(`iPhone ${installed?'PWA':'Safari'} restores late unreported viewport after long input and ${finish}`,()=>{
  const f=fixture({installed});f.focus('chat');f.viewport.offsetTop=340;f.resize(440);f.tick(5000);
  assert.equal(f.timers.size,0);assert.equal(f.styles.get('--visible-top'),'340px');
  f[finish]();f.tick(650);f.viewport.offsetTop=0;f.state.visible=852;f.tick(350);
  assert.equal(f.styles.get('--visible-top'),'0px');assert.equal(f.styles.get('--visible-height'),'852px');
  assert(!f.attrs.has('data-viewport-pan'));assert(!f.attrs.has('data-chat-keyboard'));assert.equal(f.timers.size,0);f.stop();
 });
for(const installed of [false,true])for(const notify of [false,true])
 test(`iPhone ${installed?'PWA':'Safari'} releases keyboard flags through zoom restoration ${notify?'with':'without'} resize`,()=>{
  const f=fixture({installed});f.focus('chat');f.viewport.offsetTop=340;f.resize(440);f.tick(5000);f.blur();
  f.viewport.scale=1.25;f.viewport.width=393/1.25;f.viewport.offsetLeft=72;f.resize(440/1.25);
  assert.equal(f.styles.get('--visible-top'),'340px');assert.equal(f.styles.get('--visible-height'),'352px');
  assert.equal(f.styles.get('--visible-left'),'72px');assert.equal(f.styles.get('--visible-width'),'314.4px');
  assert(f.attrs.has('data-viewport-focus-zoom'));
  f.tick(650);f.viewport.offsetTop=0;f.state.visible=852/1.25;if(notify)f.resize(f.state.visible);f.tick(350);
  assert.equal(f.styles.get('--visible-top'),'0px');assert.equal(f.styles.get('--visible-height'),'681px');
  assert.equal(f.styles.get('--visible-left'),'72px');assert.equal(f.styles.get('--visible-width'),'314.4px');
  assert(f.attrs.has('data-viewport-focus-zoom'));
  for(const name of ['data-viewport-pan','data-chat-keyboard'])assert(!f.attrs.has(name),name);
  assert(f.timers.size>0);f.viewport.scale=1;f.viewport.offsetLeft=0;f.resize(852);
  assert(!f.attrs.has('data-viewport-focus-zoom'));assert.equal(f.styles.get('--visible-width'),'393px');
  assert.equal(f.styles.get('--visible-height'),'852px');f.stop();
 });
for(const installed of [false,true])test(`iPhone ${installed?'PWA':'Safari'} keeps reading zoom native and suspends reads in background`,()=>{
 const f=fixture({installed});f.viewport.scale=1.25;f.viewport.offsetTop=40;f.viewport.offsetLeft=30;f.resize(852/1.25);
 assert.equal(f.styles.get('--visible-top'),'0px');assert.equal(f.styles.get('--visible-height'),'852px');
 assert(!f.attrs.has('data-viewport-focus-zoom'));
 f.viewport.scale=1;f.focus('chat');f.viewport.offsetTop=340;f.resize(440);f.tick(5000);
 f.document.hidden=true;f.fire('visibilitychange');const reads=f.state.reads;f.tick(30000);
 assert.equal(f.state.reads,reads);assert.equal(f.timers.size,0);
 f.document.hidden=false;f.fire('visibilitychange');f.remove();f.tick(650);f.viewport.offsetTop=0;f.state.visible=852;f.tick(350);
 assert.equal(f.styles.get('--visible-top'),'0px');assert(!f.attrs.has('data-chat-keyboard'));f.stop();
});

test('focus zoom ignores stale horizontal reports on orientation change and restores both axes',()=>{
 const f=fixture();f.focus();f.resize(440);f.viewport.scale=1.25;f.viewport.width=393/1.25;f.viewport.offsetLeft=72;f.resize(352);
 f.root.clientWidth=852;f.root.clientHeight=393;f.state.available=393;f.viewport.offsetTop=0;f.resize(393/1.25);
 assert.equal(f.styles.get('--visible-width'),'681.6px');assert.equal(f.styles.get('--visible-left'),'0px');
 f.viewport.width=852/1.25;f.viewport.offsetLeft=500;f.resize(393/1.25);assert.equal(f.styles.get('--visible-left'),'0px');
 f.viewport.offsetLeft=-3;f.resize(393/1.25);assert.equal(f.styles.get('--visible-left'),'0px');
 f.viewport.offsetLeft=50;f.resize(393/1.25);assert.equal(f.styles.get('--visible-left'),'50px');f.stop();
});
test('zoom before focus never makes the reading viewport follow visual width after keyboard dismissal',()=>{
 const f=fixture();f.viewport.scale=1.25;f.viewport.width=393/1.25;f.viewport.offsetLeft=72;f.resize(852/1.25);
 f.focus();f.resize(440/1.25);f.blur();f.resize(852/1.25);
 assert(!f.attrs.has('data-viewport-focus-zoom'));assert.equal(f.styles.get('--visible-width'),'393px');f.stop();
});

test('focus enlargement still follows X when keyboard dismissal and zoom arrive in one report',()=>{
 const f=fixture({installed:false});f.focus();f.resize(440);f.viewport.scale=1.25;f.viewport.width=393/1.25;
 f.viewport.offsetLeft=72;f.resize(852/1.25);
 assert(f.attrs.has('data-viewport-focus-zoom'));assert(!f.attrs.has('data-viewport-pan'));
 assert.equal(f.styles.get('--visible-left'),'72px');assert.equal(f.styles.get('--visible-top'),'0px');
 f.viewport.scale=1;f.viewport.width=393;f.viewport.offsetLeft=0;f.state.visible=852;f.tick(700);
 assert(!f.attrs.has('data-viewport-focus-zoom'));assert.equal(f.styles.get('--visible-width'),'393px');
 assert.equal(f.styles.get('--visible-height'),'852px');f.stop();
});

for(const options of [
 {agent:'iPhone Safari',supportsCallout:false},
 {agent:'iPad Safari',supportsCallout:false},
 {agent:'Macintosh Safari',platform:'MacIntel',maxTouchPoints:5,supportsCallout:false},
])test(`Apple input font guard is independent of touch-callout support for ${options.agent}`,()=>{
 const f=fixture(options);assert(f.attrs.has('data-apple-input'));f.stop();assert(!f.attrs.has('data-apple-input'));
});
test('Android does not receive Apple editing or focus-zoom geometry flags',()=>{
 const f=fixture({agent:'Android Chrome',installed:false,supportsCallout:false});assert(!f.attrs.has('data-apple-input'));
 f.focus();f.resize(440);f.viewport.scale=1.25;f.resize(352);assert(!f.attrs.has('data-viewport-focus-zoom'));f.stop();
});

test('returning to scale one while editing rearms focus zoom after refocusing an enlarged form',()=>{
 const f=fixture({width:390,installed:false});f.focus();f.resize(440);
 f.viewport.scale=1.25;f.viewport.width=312;f.resize(352);f.blur();f.resize(852/1.25);
 f.focus();f.viewport.scale=1;f.viewport.width=390;f.resize(440);
 f.blur();f.focus('chat');f.viewport.scale=1.25;f.viewport.width=312;f.viewport.offsetLeft=78;f.resize(352);
 f.blur();f.resize(852/1.25);
 assert(f.attrs.has('data-viewport-focus-zoom'));assert(f.attrs.has('data-viewport-focus-narrow'));
 assert.equal(f.styles.get('--visible-width'),'312px');assert.equal(f.styles.get('--visible-left'),'78px');
 assert.equal(f.styles.get('--visible-top'),'0px');assert(!f.attrs.has('data-chat-keyboard'));f.stop();
});
