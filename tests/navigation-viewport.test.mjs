import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createNavigationViewportSession,observeNavigationViewport} from '../src/client/navigation-viewport.js';

const original='width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content';
function fixture({agent='iPhone Safari',installed=true,mediaInstalled=installed,code=0,available=793,screenHeight=852,safeTop=59,safeBottom=34,reserved=true}={}){
 const styles=new Map();
 const attrs=new Set(reserved?['data-system-inset-reserved']:[]),frames=new Map(),timers=new Map(),events=new Map(),observations=[];
 const state={available,safeTop,safeBottom,editing:false,visible:true,overlay:false,portrait:true,now:0,content:original,writes:[],hitReads:0};
 let sequence=0,removed=false;
 const listen={addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)};
 const shell={},root={style:{setProperty:(k,v)=>styles.set(k,v),removeProperty:k=>styles.delete(k)},clientWidth:393,append:()=>{},hasAttribute:k=>attrs.has(k),setAttribute:k=>attrs.add(k),
  removeAttribute:k=>attrs.delete(k),toggleAttribute:(k,v)=>v?attrs.add(k):attrs.delete(k)};
 const probe={setAttribute:()=>{},getBoundingClientRect:()=>({height:state.available}),remove:()=>{removed=true;}};
 const nav={isConnected:true,closest:selector=>selector==='.app-shell'?shell:null,contains:node=>node===nav,
  getBoundingClientRect:()=>({left:0,top:state.available-60,bottom:state.available,height:state.visible?60:0,width:393})};
 const meta={getAttribute:()=>state.content,setAttribute:(k,v)=>{state.content=v;state.writes.push(v);}};
 const doc={documentElement:root,body:{},activeElement:{matches:()=>state.editing},createElement:()=>probe,querySelector:()=>meta,
  elementFromPoint:()=>{state.hitReads++;return state.overlay?{}:nav;},...listen};
 const win={document:doc,navigator:{userAgent:agent,standalone:installed},CSS:{supports:()=>true},screen:{width:393,height:screenHeight},
  visualViewport:{scale:1,...listen},matchMedia:q=>({matches:q==='(orientation:portrait)'?state.portrait:mediaInstalled}),
  getComputedStyle:()=>({paddingTop:state.safeTop+'px',paddingBottom:state.safeBottom+'px'}),performance:{now:()=>state.now},
  requestAnimationFrame:fn=>{frames.set(++sequence,fn);return sequence;},cancelAnimationFrame:id=>frames.delete(id),
  setTimeout:(fn,delay)=>{timers.set(++sequence,{fn,at:state.now+delay});return sequence;},clearTimeout:id=>timers.delete(id),
  ResizeObserver:class{constructor(fn){state.resize=fn;}observe(){}disconnect(){}},
  MutationObserver:class{constructor(fn){state.mutation=fn;}observe(target,options){observations.push({target,options});}disconnect(){}},...listen};
 const session=createNavigationViewportSession(win,()=>code);
 const detach=session.attach(nav),stop=()=>session.destroy();
 function flush(){let calls=0;while(frames.size){assert(++calls<30,'no animation-frame loop');const [id,fn]=frames.entries().next().value;frames.delete(id);fn();}}
 function tick(ms=0){state.now+=ms;for(const [id,timer] of [...timers])if(timer.at<=state.now){timers.delete(id);timer.fn();}flush();}
 function measure(name='resize'){events.get(name)?.({type:name});flush();}
 flush();
 return {state,attrs,styles,nav,root,win,events,observations,tick,measure,detach,attach:()=>session.attach(nav),stop:()=>{stop?.();if(state.resize)assert(removed);else assert(!removed);}};
}

test('legacy installed iPhone switches only viewport-fit once after stable visible navigation and preserves all other metadata',()=>{
 const f=fixture();assert.equal(f.state.writes.length,0);f.tick(119);assert.equal(f.state.writes.length,0);f.tick(1);
 assert.deepEqual(f.state.writes,[original.replace('viewport-fit=cover','viewport-fit=auto')]);
 for(let i=0;i<8;i++){f.measure();f.tick(450);}assert.equal(f.state.writes.length,1);
 assert(f.attrs.has('data-iphone-nav-auto-fit'));assert(!f.attrs.has('data-iphone-nav-auto-clear'));
 f.state.safeTop=0;f.state.safeBottom=0;f.attrs.delete('data-system-inset-reserved');f.measure();
 assert(f.attrs.has('data-iphone-nav-auto-clear'));assert.equal(f.state.available,793);
 f.state.editing=true;f.attrs.add('data-viewport-pan');f.measure('focusin');assert.equal(f.state.writes.length,1);
 f.state.editing=false;f.attrs.delete('data-viewport-pan');f.measure('focusout');assert.equal(f.state.writes.length,1);
 f.state.overlay=true;f.state.mutation();f.tick();assert.equal(f.state.content,original.replace('viewport-fit=cover','viewport-fit=auto'));assert.equal(f.state.writes.length,1);
 f.stop();assert.equal(f.state.content,original);assert.equal(f.state.writes.length,2);assert(!f.attrs.has('data-iphone-nav-auto-fit'));
});

test('hidden, input, zoom, missing proof and unstable dimensions cannot activate the legacy policy',()=>{
 for(const field of ['visible','editing','zoom','reserved']){
  const f=fixture();
  if(field==='visible')f.state.visible=false;
  if(field==='editing')f.state.editing=true;
  if(field==='zoom')f.win.visualViewport.scale=1.25;
  if(field==='reserved')f.attrs.delete('data-system-inset-reserved');
  f.measure();f.tick(500);assert.deepEqual(f.state.writes,[],field);f.stop();
 }
 const f=fixture();f.tick(100);f.state.available=792;f.measure();f.tick(100);assert.equal(f.state.writes.length,0);
 f.tick(20);assert.equal(f.state.writes.length,1);f.state.portrait=false;f.measure('orientationchange');
 assert.equal(f.state.content,original);assert(!f.attrs.has('data-iphone-nav-auto-fit'));
 f.state.available=793;f.state.portrait=true;f.measure('orientationchange');f.tick(120);assert.equal(f.state.writes.length,3);
 f.stop();assert.equal(f.state.content,original);
});

test('native builds 18 and 19 consume only proven duplicate inset, preserving genuine inset, keyboard, zoom and browser modes',()=>{
 for(const code of [0,17,18,19,20]){
  const supported=code===18||code===19;
  for(const [name,available,safeBottom,portrait,width,keyboard,scale,duplicate,input] of [
   ['reserved window',780,48,true,393,false,1,true,2],
   ['genuine system inset',852,48,true,393,false,1,false,48],
   ['zero inset',780,0,true,393,false,1,false,2],
   ['landscape',780,48,false,393,false,1,false,48],
   ['narrow window',780,48,true,380,false,1,false,48],
   ['keyboard',560,48,true,393,true,1,false,2],
   ['zoom',780,48,true,393,false,1.25,false,48],
  ]){
   const f=fixture({agent:code?'Android OktaDeskMobile OktaDesk/'+code:'Android Chrome',installed:false,code,available,safeTop:24,safeBottom,reserved:false});
   f.state.portrait=portrait;f.win.screen.width=width;f.win.visualViewport.scale=scale;
   if(keyboard)f.attrs.add('data-viewport-pan');
   f.measure();
   const label='build '+code+' '+name;
   assert.equal(f.attrs.has('data-mobile-native18'),supported,label);
   assert.equal(f.attrs.has('data-nav-native-inset-reserved'),supported&&duplicate,label);
   assert.equal(f.styles.get('--chat-input-bottom'),(!supported&&duplicate?safeBottom:input)+'px',label);
   assert.equal(f.state.hitReads,0);assert.equal(f.observations.length,0);
   f.tick(500);assert.deepEqual(f.state.writes,[],label);assert.equal(f.state.content,original,label);
   f.stop();assert(!f.attrs.has('data-mobile-native18'),label);assert(!f.attrs.has('data-nav-native-inset-reserved'),label);
  }
 }
});

test('Safari adjusts only an excessive navigation inset, while iPad and ordinary browsers never change viewport policy',()=>{
 for(const [agent,installed,safeBottom,expected] of [
  ['iPhone Safari',false,34,true],['iPhone Safari',false,93,true],['iPhone Safari',false,0,false],
  ['iPhone Safari',false,16,false],['iPhone CriOS Safari',false,34,false],
  ['iPad Safari',true,34,false],['Android Chrome',false,48,false],
 ]){
  const f=fixture({agent,installed,safeBottom,reserved:false});f.tick(500);
  assert.equal(f.attrs.has('data-iphone-safari-nav'),expected,agent+' '+safeBottom);
  assert.deepEqual(f.state.writes,[]);assert.equal(f.state.hitReads,0);assert.equal(f.observations.length,0);f.stop();
 }
 const f=fixture();
 assert(f.observations.every(({options})=>!options.subtree));
 assert(f.observations.every(({options})=>!options.attributeFilter?.includes('style')));f.stop();
});

test('viewport intervention is attached to the navigation ref and has no composer, header or dialog layout rules',()=>{
 const app=readFileSync(new URL('../src/client/app.jsx',import.meta.url),'utf8');
 assert.match(app,/<nav ref=\{navigationRef\} className="mobile-nav"/);
 const source=readFileSync(new URL('../src/client/navigation-viewport.js',import.meta.url),'utf8');
 assert.match(source,/session\.current\.attach\(nav\)/);
 assert.match(source,/useLayoutEffect\(\(\)=>\(\)=>\{session\.current\?\.destroy\(\)/);
 assert.doesNotMatch(source,/subtree:true|screen\.height\s*\+|height\s*=\s*win\.screen/);
});

test('installed iPhone detection supports navigator standalone without enabling compact rules on iPad or browser pages',()=>{
 const fallback=fixture({installed:true,mediaInstalled:false});fallback.tick(120);
 assert(fallback.attrs.has('data-installed-iphone'));assert.equal(fallback.state.writes.length,1);
 fallback.stop();assert(!fallback.attrs.has('data-installed-iphone'));
 for(const [agent,installed,expected] of [['iPhone Safari',true,true],['iPhone Safari',false,false],['iPad Safari',true,false],['Android',false,false]]){
  const f=fixture({agent,installed});assert.equal(f.attrs.has('data-installed-iphone'),expected);f.stop();
 }
});

test('background retains the active App policy and logout cleanup restores the original metadata',()=>{
 const f=fixture();f.tick(120);assert.equal(f.state.writes.length,1);
 f.win.document.hidden=true;f.events.get('visibilitychange')({type:'visibilitychange'});
 assert.equal(f.state.writes.length,1);
 f.win.document.hidden=false;f.measure('visibilitychange');f.tick(500);
 assert.equal(f.state.writes.length,1);f.stop();assert.equal(f.state.content,original);
});
test('pointer and touch input postpone initial viewport mutation through the compatibility click window',()=>{
 const f=fixture();
 f.events.get('pointerdown')({type:'pointerdown',pointerId:1});
 f.events.get('touchstart')({type:'touchstart',touches:[{identifier:1}]});f.tick(500);
 assert.equal(f.state.writes.length,0);
 f.events.get('pointerup')({type:'pointerup',pointerId:1});f.tick(500);assert.equal(f.state.writes.length,0);
 f.events.get('touchend')({type:'touchend',touches:[]});f.tick(399);assert.equal(f.state.writes.length,0);
 f.tick(1);assert.equal(f.state.writes.length,0);f.tick(120);assert.equal(f.state.writes.length,1);
 f.stop();
});
test('composer insets distinguish real zero, reserved window, successful auto, keyboard and native system reservation',()=>{
 for(const [options,expected] of [[{reserved:false,safeBottom:34},16],[{reserved:false,safeBottom:0},2],
  [{reserved:true,safeBottom:34},2],[{agent:'Android OktaDesk/18',installed:false,code:18,available:780,safeTop:24,safeBottom:48,reserved:false},2],
  [{agent:'Android OktaDesk/18',installed:false,code:18,available:852,safeTop:0,safeBottom:48,reserved:false},48],
  [{agent:'Android Chrome',installed:false,safeBottom:0,reserved:false},2],
  [{agent:'Android Chrome',installed:false,safeBottom:48,reserved:false},48],
  [{agent:'iPhone CriOS Safari',installed:false,safeBottom:34,reserved:false},16]]){
  const f=fixture(options);assert.equal(f.styles.get('--chat-input-bottom'),expected+'px');f.stop();
 }
 const f=fixture();f.tick(120);f.state.safeTop=0;f.state.safeBottom=0;f.measure();assert.equal(f.styles.get('--chat-input-bottom'),'16px');
 f.attrs.add('data-viewport-pan');f.measure();assert.equal(f.styles.get('--chat-input-bottom'),'2px');f.stop();
});

test('keyboard-driven viewport orientation changes keep policy while a real orientation event restores it',()=>{
 const f=fixture();f.tick(120);f.state.editing=true;f.attrs.add('data-viewport-pan');f.state.portrait=false;f.measure('resize');
 assert.equal(f.state.writes.length,1);assert.equal(f.styles.get('--chat-input-bottom'),'2px');
 f.measure('orientationchange');assert.equal(f.state.content,original);f.stop();
});

test('temporary navigation removal and return preserve the one settled App policy',()=>{
 const f=fixture();f.tick(120);f.state.safeTop=0;f.state.safeBottom=0;f.measure();
 f.detach();f.nav.isConnected=false;f.measure();f.tick(500);
 assert.equal(f.state.writes.length,1);assert(f.attrs.has('data-iphone-nav-auto-clear'));
 f.nav.isConnected=true;f.attach();f.tick(500);assert.equal(f.state.writes.length,1);
 f.stop();assert.equal(f.state.content,original);assert.equal(f.state.writes.length,2);
});

test('pageshow releases an interrupted pointer chain without requiring a lost pointerup',()=>{
 const f=fixture();f.events.get('pointerdown')({type:'pointerdown',pointerId:8});
 f.events.get('touchstart')({type:'touchstart',touches:[{identifier:8}]});f.tick(500);assert.equal(f.state.writes.length,0);
 f.measure('pageshow');f.tick(400);f.tick(120);assert.equal(f.state.writes.length,1);f.stop();
});
