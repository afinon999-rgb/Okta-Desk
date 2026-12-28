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
 return {state,styles,attrs,timers,frames,document,root,viewport,tick,fire,focus,resize,scroll:()=>fire('scroll',viewEvents),show:()=>fire('pageshow',winEvents),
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

for(const installed of [false,true])test('iPhone focus scale and width can precede keyboard reports, standalone='+installed,()=>{
 const f=fixture({installed});f.focus();
 Object.assign(f.viewport,{scale:1.25,width:314.4,offsetLeft:78.6});f.resize(681.6);
 assert.equal(f.styles.get('--visible-width'),'314.4px');assert.equal(f.styles.get('--visible-left'),'78.6px');
 assert.equal(f.styles.get('--visible-height'),'681px');assert(!f.attrs.has('data-viewport-pan'));
 Object.assign(f.viewport,{scale:1,offsetLeft:0,offsetTop:230});f.resize(435);
 assert.equal(f.styles.get('--visible-width'),'314.4px');assert.equal(f.styles.get('--visible-top'),'230px');
 assert.equal(f.styles.get('--visible-left'),'0px');assert(f.attrs.has('data-viewport-pan'));
 Object.assign(f.viewport,{scale:1.25,width:393,offsetLeft:72});f.resize(348);
 assert.equal(f.styles.get('--visible-width'),'314.4px');assert.equal(f.styles.get('--visible-left'),'72px');f.stop();
});
test('a small focus enlargement is visible but the same enlargement before focus is native',()=>{
 const f=fixture();f.focus();f.viewport.scale=1.015;f.viewport.width=393/1.015;f.resize(852/1.015);
 assert(f.attrs.has('data-viewport-focus-zoom'));assert(parseFloat(f.styles.get('--visible-width'))<388);f.stop();
 const g=fixture();g.viewport.scale=1.015;g.viewport.width=393/1.015;g.resize(852/1.015);g.focus();g.resize(440);g.blur();g.resize(852/1.015);
 assert(!g.attrs.has('data-viewport-focus-zoom'));assert.equal(g.styles.get('--visible-width'),'393px');g.stop();
});
test('delayed focus scale follows dismissal, later reading zoom does not',()=>{
 for(const wait of [450,2000]){
  const f=fixture();f.focus();f.resize(440);f.blur();f.resize(852);f.tick(wait);
  Object.assign(f.viewport,{scale:1.25,width:314.4,offsetLeft:72});f.resize(681.6);
  assert.equal(f.attrs.has('data-viewport-focus-zoom'),wait===450);f.stop();
 }
});
test('iPhone ignores a stale pan without an editor and bounds pan where the keyboard is real',()=>{
 const f=fixture();f.viewport.offsetTop=511;f.resize(341);
 assert.equal(f.styles.get('--visible-top'),'0px');assert.equal(f.styles.get('--visible-height'),'852px');
 f.focus('chat');f.resize(440);assert.equal(f.styles.get('--visible-top'),'412px');f.stop();
});
for(const scale of [1,1.25])test('return from a thread discards a disconnected editor even after a late resize, scale='+scale,()=>{
 const f=fixture();f.focus('chat');
 Object.assign(f.viewport,{scale,width:393/scale,offsetLeft:scale===1?0:72,offsetTop:405});
 const height=scale===1?341:273;f.resize(height);f.tick(5100);assert(f.attrs.has('data-chat-keyboard'));
 f.document.querySelector=selector=>selector.includes('.app-shell')?{}:null;
 f.remove();f.resize(height);f.tick(5300);
 assert.equal(f.styles.get('--visible-top'),'0px');assert.equal(f.styles.get('--visible-height'),Math.floor(852/scale)+'px');
 assert.equal(f.styles.get('--covered-bottom'),(852-Math.floor(852/scale))+'px');
 assert(!f.attrs.has('data-chat-keyboard'));assert(!f.attrs.has('data-viewport-pan'));assert.equal(f.timers.size,0);
 f.focus('chat');f.resize(height);f.tick(5500);assert(f.attrs.has('data-chat-keyboard'));
 f.blur();f.tick(5500);assert(f.attrs.has('data-chat-keyboard'));f.stop();
});
test('an overlay on the list retains the keyboard when the previous field is removed',()=>{
 const f=fixture();f.focus('chat');f.viewport.offsetTop=511;f.resize(341);
 f.document.querySelector=selector=>selector.includes('.app-shell')||selector.includes('.scrim')?{}:null;
 f.remove();f.tick(5100);assert.equal(f.styles.get('--visible-top'),'511px');assert(f.attrs.has('data-chat-keyboard'));f.stop();
});
test('late silent X and Y updates are measured once the first three seconds have elapsed',()=>{
 const f=fixture();f.focus('chat');Object.assign(f.viewport,{scale:1.25,width:314.4,offsetLeft:78.6});f.resize(273);
 f.tick(3225);f.viewport.offsetLeft=0;f.tick(530);assert.equal(f.styles.get('--visible-left'),'0px');
 f.tick(1500);assert.equal(f.timers.size,0);f.stop();
 const g=fixture();g.focus('chat');g.viewport.offsetTop=511;g.resize(341);g.blur();g.tick(3400);
 g.state.visible=852;g.viewport.offsetTop=0;g.tick(530);
 assert.equal(g.styles.get('--visible-top'),'0px');assert.equal(g.styles.get('--visible-height'),'852px');assert.equal(g.timers.size,0);g.stop();
});

for(const installed of [false,true])for(const [width,height] of [[375,812],[393,852],[430,932]]){
 for(const finish of ['remove','blur','release'])test(`large keyboard viewport: ${finish}, ${width}×${height}, installed=${installed}`,()=>{
  const f=fixture({width,height,installed});
  f.focus('chat');f.resize(height-341);
  if(finish==='remove'){
   f.viewport.offsetTop=341;f.fire('focusin');f.tick(5300);
   f.remove();f.tick(3460);
  }else{
   Object.assign(f.viewport,{scale:1.25,width:width/1.25,offsetTop:190,offsetLeft:Math.floor(width*.19)});
   f.resize((height-341)/1.25);f.tick(5300);
   if(finish==='blur')f.blur();
   f.viewport.scale=1;f.resize(height-341);f.tick(3500);
  }
  assert(f.attrs.has('data-viewport-pan'));assert.equal(f.styles.get('--visible-height'),(height-341)+'px');
  Object.assign(f.viewport,{width,offsetTop:0,offsetLeft:0});f.state.visible=height;f.tick(1500);
  assert.equal(f.styles.get('--visible-top'),'0px');assert.equal(f.styles.get('--visible-height'),height+'px');
  assert.equal(f.styles.get('--visible-width'),width+'px');assert.equal(f.styles.get('--visible-left'),'0px');
  assert(!f.attrs.has('data-viewport-pan'));assert.equal(f.timers.size,0);f.stop();
 });
}
test('scrolling does not renew the dismissal window or clear the reported keyboard',()=>{
 const f=fixture();f.focus();f.resize(511);f.blur();
 for(let i=0;i<30;i++){f.tick(200);f.scroll();}
 assert(f.attrs.has('data-viewport-pan'));assert.equal(f.styles.get('--visible-height'),'511px');
 assert.equal(f.timers.size,0);f.stop();
});

for(const installed of [false,true])test('focus zoom tracks valid vertical pan before and after the keyboard, standalone='+installed,()=>{
 const f=fixture({installed});f.focus('chat');
 Object.assign(f.viewport,{scale:1.25,width:314.4,offsetLeft:72,offsetTop:106.2});f.resize(681.6);
 assert.equal(f.styles.get('--visible-top'),'106px');assert.equal(f.styles.get('--covered-bottom'),'65px');
 f.tick(4900);f.resize(352);f.blur();f.resize(681.6);
 assert.equal(f.styles.get('--visible-top'),'106px');assert(!f.attrs.has('data-viewport-pan'));
 for(const top of [340,511,-1,Infinity]){
  f.viewport.offsetTop=top;f.scroll();assert.equal(f.styles.get('--visible-top'),'0px');
 }
 f.viewport.offsetTop=105.7;f.scroll();assert.equal(f.styles.get('--visible-top'),'106px');
 f.focus('chat');f.resize(352);
 f.document.querySelector=selector=>selector.includes('.app-shell')?{}:null;
 f.remove();assert.equal(f.styles.get('--visible-top'),'0px');
 f.resize(681.6);assert.equal(f.styles.get('--visible-top'),'0px');f.stop();
});

test('split chat rows follow the focused visual size only',()=>{
 const f=fixture();f.focus('chat');
 for(const [width,height,compact,stack] of [[303,350,false,false],[302,350,true,false],[242,350,true,false],[241,350,true,true],[250,142,true,true],[160,142,true,true],[393,852,false,false]]){
  Object.assign(f.viewport,{width,scale:393/width});f.resize(height);
  assert.equal(f.attrs.has('data-zoom-chat'),compact);assert.equal(f.attrs.has('data-zoom-chat-stack'),stack);
 }
 f.stop();
 const g=fixture();Object.assign(g.viewport,{width:196.5,scale:2});g.resize(426);
 assert(!g.attrs.has('data-zoom-chat'));assert(!g.attrs.has('data-zoom-chat-stack'));g.stop();
});

for(const installed of [false,true])for(const destination of ['.app-shell','.email-screen'])test(`iPhone restores ${destination} after its editor is replaced, standalone=${installed}`,()=>{
 const f=fixture({installed});
 f.document.querySelector=selector=>selector.includes(destination)?{}:null;
 f.focus();f.viewport.offsetTop=340;f.resize(440);f.tick(5100);f.remove();f.tick(5400);
 assert.equal(f.styles.get('--visible-height'),'852px');assert.equal(f.styles.get('--visible-top'),'0px');
 assert(!f.attrs.has('data-viewport-pan'));assert.equal(f.timers.size,0);
 f.focus();f.resize(440);assert(f.attrs.has('data-viewport-pan'));f.stop();
});

test('thread class hides a connected chat search without emitting a resize, a replacement input and a simple blur retain keyboard coverage',()=>{
 const f=fixture();f.document.querySelector=selector=>selector.includes('.app-shell')?{}:null;
 f.focus('chat');const search=f.document.activeElement;
 f.viewport.offsetTop=300;f.resize(511);f.blur();f.tick(6000);assert(f.attrs.has('data-viewport-pan'));
 search.getClientRects=()=>[];
 f.state.observer([{type:'attributes',target:{contains:node=>node===search}}]);f.tick(10);
 assert(search.isConnected);assert.equal(f.styles.get('--visible-height'),'852px');assert.equal(f.styles.get('--visible-top'),'0px');
 f.focus('chat');f.resize(511);assert(f.attrs.has('data-viewport-pan'));
 const previous=f.document.activeElement;previous.isConnected=false;
 f.state.observer([]);f.focus();f.tick(5100);assert(f.attrs.has('data-viewport-pan'));f.stop();
});

for(const installed of [true,false])for(const mode of ['stale width','stale scale','stale scale after close'])test(`iPhone ignores impossible focus geometry: ${mode}, standalone=${installed}`,()=>{
 const f=fixture({installed});f.document.querySelector=selector=>selector.includes('.app-shell')?{}:null;
 f.focus('chat');f.resize(440);
 Object.assign(f.viewport,{scale:1.25,width:314.4,offsetTop:273,offsetLeft:72});f.resize(352);
 assert(f.attrs.has('data-viewport-focus-zoom'));
 if(mode.endsWith('close'))f.remove();
 if(mode==='stale width'){f.viewport.scale=1;f.resize(440);assert(f.attrs.has('data-viewport-pan'));f.resize(811);}
 else{f.viewport.width=393;f.resize(852);}
 f.tick(5200);
 for(const name of ['data-viewport-focus-zoom','data-viewport-pan','data-zoom-chat','data-chat-keyboard'])assert(!f.attrs.has(name),name);
 for(const [name,value] of Object.entries({width:393,height:852,left:0,top:0}))assert.equal(f.styles.get('--visible-'+name),value+'px');
 f.stop();
});

test('file, color, range, date, disabled and read-only controls do not turn reading zoom into a keyboard session',()=>{
 for(const options of [{type:'file'},{type:'range'},{type:'color'},{type:'date'},{type:'text',disabled:true},{type:'textarea',readOnly:true}]){
  const f=fixture();f.document.activeElement={...options,isConnected:true,matches:selector=>selector.includes('input'),closest:()=>null};
  f.fire('focusin');Object.assign(f.viewport,{scale:1.25,width:314.4,offsetLeft:72});f.resize(681.6);
  assert(!f.attrs.has('data-viewport-focus-zoom'));assert.equal(f.styles.get('--visible-width'),'393px');f.stop();
 }
});

test('shallow landscape chat reserves one row for composing, releasing it on keyboard close',()=>{
 const f=fixture({width:844,height:390});f.focus('chat');
 Object.assign(f.viewport,{scale:1.5,width:844/1.5,offsetLeft:236,offsetTop:162});f.resize(120);
 assert(f.attrs.has('data-short-chat'));assert(!f.attrs.has('data-zoom-chat'));
 f.resize(160);assert(!f.attrs.has('data-short-chat'));f.resize(120);f.stop();assert(!f.attrs.has('data-short-chat'));
});
