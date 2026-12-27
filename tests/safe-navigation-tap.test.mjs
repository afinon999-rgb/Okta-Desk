import test from 'node:test';
import assert from 'node:assert/strict';
import {watchSafeNavigationTaps} from '../src/client/safe-navigation-tap.js';
import {watchSectionSwipes} from '../src/client/section-swipes.js';
function fixture(watch=watchSafeNavigationTaps){
 const listeners=new Map(),windowEvents=new Map(),viewEvents=new Map(),timers=new Map();let sequence=0;
 const state={now:0,safe:true,form:false,composer:false,disabled:false,overlay:false,top:0,actions:[],hidden:false};
 const listen=map=>({addEventListener:(k,fn)=>map.set(k,fn),removeEventListener:k=>map.delete(k)});
 const button={isConnected:true,type:'button',get disabled(){return state.disabled;},getAttribute:()=>null,
  matches:selector=>selector.includes('.mobile-nav')?state.safe:state.composer,
  closest:selector=>selector==='button'?button:selector==='form'&&state.form?{}:null,
  contains:el=>el===button||el?.ownerButton===button,getBoundingClientRect:()=>({left:0,top:state.top,width:44,height:44}),
  dispatchEvent:e=>{e.target=button;listeners.get('click')?.(e);if(!e.defaultPrevented)state.actions.push(e.isTrusted?'native':'fallback');}};
 const win={...listen(windowEvents),performance:{now:()=>state.now},visualViewport:{scale:1,...listen(viewEvents)},
  setTimeout:(fn,delay)=>{timers.set(++sequence,{fn,at:state.now+delay});return sequence;},clearTimeout:id=>timers.delete(id),
  MouseEvent:class{constructor(type,values){Object.assign(this,values,{type,isTrusted:false,defaultPrevented:false});}preventDefault(){this.defaultPrevented=true;}stopImmediatePropagation(){}}};
 const doc={defaultView:win,...listen(listeners),get hidden(){return state.hidden;},elementFromPoint:()=>state.overlay?{}:button};
 const stop=watch(doc),finger={identifier:1,clientX:20,clientY:20};
 function fire(type,extra={}){
  const event={type,target:button,timeStamp:state.now,touches:type==='touchend'?[]:[finger],changedTouches:[finger],cancelable:true,
   defaultPrevented:false,isTrusted:true,detail:1,clientX:20,clientY:20,preventDefault(){this.defaultPrevented=true;},stopImmediatePropagation(){this.stopped=true;},...extra};
  listeners.get(type)?.(event);return event;
 }
 function advance(ms){state.now+=ms;for(const [id,t] of [...timers])if(t.at<=state.now){timers.delete(id);t.fn();}}
 function native(extra={}){const e=fire('click',extra);if(!e.defaultPrevented)state.actions.push('native');return e;}
 return {state,win,button,finger,listeners,windowEvents,viewEvents,fire,advance,native,stop};
}
test('native click remains immediate and runs once without consuming touchend',()=>{
 const f=fixture();f.fire('touchstart');f.advance(50);assert(!f.fire('touchend').defaultPrevented);
 assert(!f.native().defaultPrevented);assert.deepEqual(f.state.actions,['native']);f.advance(1000);assert.deepEqual(f.state.actions,['native']);f.stop();
});
test('a missing click gets exactly one safe pointer-style fallback and a late compatibility click cannot duplicate it',()=>{
 const f=fixture();f.fire('touchstart');f.advance(50);f.fire('touchend');f.advance(399);assert.deepEqual(f.state.actions,[]);
 f.advance(1);assert.deepEqual(f.state.actions,['fallback']);assert(f.native({isTrusted:false}).defaultPrevented);assert.deepEqual(f.state.actions,['fallback']);
 f.fire('pointerdown');f.fire('touchstart');f.advance(50);f.fire('touchend');assert(!f.native().defaultPrevented);
 f.advance(1000);assert.deepEqual(f.state.actions,['fallback','native']);f.stop();
});
test('unsafe actions, ordinary form buttons, overlays, changed geometry and interrupted gestures never get fallback clicks',()=>{
 for(const invalid of ['unsafe','form','disabled','overlay','moved-target','move','edge-swipe','hold','multi','cancel','scroll','viewport','background','removed']){
  const f=fixture();
  if(invalid==='unsafe')f.state.safe=false;if(invalid==='form')f.state.form=true;if(invalid==='disabled')f.state.disabled=true;
  f.fire('touchstart');
  if(invalid==='overlay')f.state.overlay=true;if(invalid==='moved-target')f.state.top=-59;
  if(invalid==='move'||invalid==='edge-swipe')f.fire('touchmove',{touches:[{...f.finger,clientX:120}]});
  if(invalid==='multi')f.fire('touchmove',{touches:[f.finger,{...f.finger,identifier:2}]});
  if(invalid==='cancel')f.fire('touchcancel');if(invalid==='scroll')f.listeners.get('scroll')();
  if(invalid==='viewport'){f.state.top=16;f.viewEvents.get('resize')();}if(invalid==='hold')f.advance(450);
  f.fire('touchend');
  if(invalid==='background'){f.state.hidden=true;f.listeners.get('visibilitychange')();}
  if(invalid==='removed')f.button.isConnected=false;
  f.advance(1000);assert.deepEqual(f.state.actions,[],invalid);f.stop();
 }
});
test('only the three explicit local composer openers may fall back within a form',()=>{
 const f=fixture();f.state.form=true;f.state.composer=true;f.fire('touchstart');f.advance(50);f.fire('touchend');f.advance(400);
 assert.deepEqual(f.state.actions,['fallback']);f.stop();assert.equal(f.listeners.size+f.windowEvents.size+f.viewEvents.size,0);
});

test('noncancelable touchend, SVG and label targets still recover a missing click once',()=>{
 for(const child of ['svg','label']){
  const f=fixture(),target={ownerButton:f.button,closest:()=>f.button};
  f.fire('touchstart',{target});f.advance(50);f.fire('touchend',{target,cancelable:false});f.advance(400);
  assert.deepEqual(f.state.actions,['fallback'],child);
  assert(f.native({target}).defaultPrevented);f.stop();
 }
});
test('touch/pen pointerup covers missing touch and click, including a partial touch sequence',()=>{
 for(const pointerType of ['touch','pen'])for(const partial of [false,true]){
  const f=fixture(),pointer={pointerType,pointerId:7,isPrimary:true,button:0};
  f.fire('pointerdown',pointer);if(partial)f.fire('touchstart');f.advance(50);f.fire('pointerup',pointer);
  f.fire('touchend');f.advance(400);assert.deepEqual(f.state.actions,['fallback']);
  assert(f.native().defaultPrevented);f.stop();
 }
});
test('pointer fallback rejects mouse, movement, nonprimary, hold, interruption and prevented events',()=>{
 for(const invalid of ['mouse','move','nonprimary','hold','cancel','prevented','geometry']){
  const f=fixture(),pointer={pointerType:invalid==='mouse'?'mouse':'touch',pointerId:7,isPrimary:invalid!=='nonprimary',button:0};
  f.fire('pointerdown',pointer);f.advance(invalid==='hold'?450:50);
  if(invalid==='move')f.fire('pointermove',{...pointer,clientX:100});
  if(invalid==='cancel')f.fire('pointercancel',pointer);
  if(invalid==='geometry')f.state.top=16;
  f.fire('pointerup',{...pointer,defaultPrevented:invalid==='prevented'});f.advance(400);
  assert.deepEqual(f.state.actions,[],invalid);f.stop();
 }
});
test('late click guard never intercepts an unrelated target at the previous coordinates',()=>{
 const f=fixture();f.fire('touchstart');f.advance(50);f.fire('touchend');f.advance(400);
 const other=f.native({target:{}});assert(!other.defaultPrevented);assert(!other.stopped);
 assert.deepEqual(f.state.actions,['fallback','native']);f.stop();
});

test('a partial touch/pointer sequence is cancelled by later touchcancel or preventDefault',()=>{
 for(const invalid of ['cancel','prevented','scroll','viewport','other-pointer']){
  const f=fixture(),pointer={pointerType:'touch',pointerId:7,isPrimary:true,button:0};
  f.fire('pointerdown',pointer);f.fire('touchstart');f.advance(50);
  f.fire('pointerup',{...pointer,defaultPrevented:invalid==='prevented'});
  if(invalid==='cancel')f.fire('touchcancel');if(invalid==='scroll')f.listeners.get('scroll')();
  if(invalid==='viewport'){f.state.top=16;f.viewEvents.get('resize')();}if(invalid==='other-pointer')f.fire('pointerdown',{...pointer,pointerId:8,isPrimary:false});
  f.advance(400);assert.deepEqual(f.state.actions,[],invalid);f.stop();
 }
});

test('preventDefault after capture on pointerup or touchend cancels an already queued fallback',()=>{
 for(const source of ['pointerup','touchend']){
  const f=fixture(),pointer={pointerType:'touch',pointerId:7,isPrimary:true,button:0};
  f.fire('pointerdown',pointer);f.fire('touchstart');f.advance(50);const up=f.fire('pointerup',pointer);
  const end=f.fire('touchend');(source==='pointerup'?up:end).preventDefault();f.advance(400);
  assert.deepEqual(f.state.actions,[],source);f.stop();
 }
});

test('non-Apple section gestures recover only the bottom navigation and thread back button once',t=>{
 t.mock.getter(globalThis,'navigator',()=>({userAgent:'Android',platform:'Linux'}));
 t.after(()=>{delete globalThis.window;delete globalThis.document;});
 const allowed=['.mobile-nav button','.thread-head .mobile-back'];
 // Exercise the selector actually installed by the app, including the missing-click pointer path.
 for(const target of [...allowed,'.thread-head .text-button','.board-actions>button']){
  for(const mode of ['native','missing','late','cancel','move']){
   const f=fixture(doc=>{
    globalThis.document=doc;globalThis.window=doc.defaultView;
    return watchSectionSwipes();
   });
   f.button.matches=selector=>{
    const scope=selector.split(',');
    assert.deepEqual(scope,allowed);
    return scope.includes(target);
   };
   const pointer={pointerType:'touch',pointerId:7,isPrimary:true,button:0};
   f.fire('pointerdown',pointer);f.advance(50);
   if(mode==='move')f.fire('pointermove',{...pointer,clientY:36});
   f.fire(mode==='cancel'?'pointercancel':'pointerup',pointer);
   if(mode==='native')assert(!f.native().defaultPrevented);
   const first=mode==='native'?['native']:[];
   f.advance(399);assert.deepEqual(f.state.actions,first);
   f.advance(51);
   const fallback=allowed.includes(target)&&['missing','late'].includes(mode);
   if(mode==='late')assert.equal(f.native().defaultPrevented,fallback);
   const expected=fallback?['fallback']:mode==='late'?['native']:first;
   assert.deepEqual(f.state.actions,expected,target+' '+mode);
   f.stop();
  }
 }
});

// Installed Safari reports viewport settling without moving the tapped target.
for(const [surface,type] of [['windowEvents','resize'],['viewEvents','resize'],['viewEvents','scroll']]){
 test(`stationary ${surface} ${type} preserves the first tap and late click deduplication`,()=>{
  const f=fixture();f.fire('touchstart');f.advance(50);f.fire('touchend');
  f[surface].get(type)?.({type});f.advance(400);
  assert.deepEqual(f.state.actions,['fallback']);
  f[surface].get(type)?.({type});assert(f.native().defaultPrevented);
  assert.deepEqual(f.state.actions,['fallback']);f.stop();
 });
}
