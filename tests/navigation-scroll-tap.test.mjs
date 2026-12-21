import test from 'node:test';
import assert from 'node:assert/strict';
import {watchSafeNavigationTaps} from '../src/client/safe-navigation-tap.js';

function fixture(scope='navigation',installed=true,agent='iPhone Safari'){
 const events=new Map(),timers=new Map();let timerId=0;
 const workspace={isConnected:true,scrollTop:160,scrollLeft:0,contains:()=>scope==='inside'};
 const state={now:0,actions:0,top:700,overlay:false,current:workspace};
 const root={scrollTop:0,scrollLeft:0};
 const panel={contains:node=>node===wrapper||node===button};
 const wrapper={closest:()=>null};
 const button={isConnected:true,disabled:false,type:'button',getAttribute:()=>null,matches:()=>true,
  closest:selector=>selector==='button'?button:selector==='.mobile-nav,.board-header'&&scope!=='other'?panel:null,
  contains:node=>node===button,getBoundingClientRect:()=>({left:0,top:state.top,width:100,height:50}),
  dispatchEvent:event=>{event.target=button;events.get('click')?.(event);if(!event.defaultPrevented)state.actions++;}};
 const win={navigator:{userAgent:agent,standalone:installed},scrollX:0,scrollY:0,CSS:{supports:()=>true},performance:{now:()=>state.now},visualViewport:{scale:1,addEventListener(){},removeEventListener(){}},addEventListener(){},removeEventListener(){},
  setTimeout:(fn,delay)=>{timers.set(++timerId,{fn,at:state.now+delay});return timerId;},clearTimeout:id=>timers.delete(id),
  MouseEvent:class{constructor(type,values){Object.assign(this,values,{type,defaultPrevented:false});}preventDefault(){this.defaultPrevented=true;}stopImmediatePropagation(){}}};
 const doc={scrollingElement:root,defaultView:win,hidden:false,addEventListener:(type,fn)=>events.set(type,fn),removeEventListener:type=>events.delete(type),
  getElementById:id=>id==='main-workspace'?state.current:null,elementFromPoint:()=>state.overlay?{}:button};
 const stop=watchSafeNavigationTaps(doc),point={identifier:1,clientX:30,clientY:720};
 const fire=type=>events.get(type)?.({target:button,timeStamp:state.now,defaultPrevented:false,touches:type==='touchend'?[]:[point],changedTouches:[point]});
 const advance=ms=>{state.now+=ms;for(const [id,timer] of [...timers])if(timer.at<=state.now){timers.delete(id);timer.fn();}};
 return {state,workspace,root,win,doc,wrapper,button,events,fire,advance,scroll:event=>events.get('scroll')(event),stop};
}

test('a delayed unchanged main-workspace scroll preserves a stationary outside navigation tap',()=>{
 for(const phase of ['touchstart','touchend']){
  const f=fixture();f.fire('touchstart');f.advance(35);
  if(phase==='touchend')f.fire('touchend');
  f.scroll({target:f.workspace});
  if(phase==='touchstart')f.fire('touchend');
  f.advance(400);assert.equal(f.state.actions,1,phase);f.stop();
 }
});
test('real main-workspace movement in either axis still cancels outside navigation fallback',()=>{
 for(const axis of ['scrollTop','scrollLeft']){
  const f=fixture();f.fire('touchstart');f.advance(35);f.fire('touchend');
  f.workspace[axis]+=1;f.scroll({target:f.workspace});f.advance(400);assert.equal(f.state.actions,0,axis);f.stop();
 }
});
test('foreign, missing, removed and replaced scroll sources always cancel the tap',()=>{
 for(const source of ['foreign','missing','removed','replaced']){
  const f=fixture();f.fire('touchstart');f.advance(35);f.fire('touchend');
  if(source==='removed')f.workspace.isConnected=false;
  if(source==='replaced')f.state.current={...f.workspace};
  f.scroll(source==='missing'?undefined:{target:source==='foreign'?{}:f.workspace});
  f.advance(400);assert.equal(f.state.actions,0,source);f.stop();
 }
});
test('unchanged workspace scroll cannot rescue moved or covered targets, inside controls or other safe openers',()=>{
 for(const invalid of ['geometry','overlay','inside','other']){
  const f=fixture(invalid);f.fire('touchstart');f.advance(35);f.fire('touchend');
  if(invalid==='geometry')f.state.top+=5;if(invalid==='overlay')f.state.overlay=true;
  f.scroll({target:f.workspace});f.advance(400);assert.equal(f.state.actions,0,invalid);f.stop();
 }
});

test('stationary document/root scroll and passive panel click preserve the fast iPhone fallback',()=>{
 for(const source of ['doc','root'])for(const phase of ['touchstart','touchend']){
  const f=fixture();f.fire('touchstart');f.advance(35);
  if(phase==='touchend')f.fire('touchend');
  f.scroll({target:f[source]});if(phase==='touchstart')f.fire('touchend');
  const click={target:f.wrapper,clientX:30,clientY:720};f.events.get('click')(click);
  f.advance(79);assert.equal(f.state.actions,0);f.advance(1);assert.equal(f.state.actions,1);f.stop();
 }
});
test('document notifications never rescue actual scroll, overlays, changed targets or inside controls',()=>{
 for(const invalid of ['rootTop','rootLeft','windowX','windowY','workspace','overlay','geometry','inside','other','replaced']){
  const f=fixture(invalid);f.fire('touchstart');f.advance(35);f.fire('touchend');
  if(invalid==='rootTop')f.root.scrollTop++;if(invalid==='rootLeft')f.root.scrollLeft++;
  if(invalid==='windowX')f.win.scrollX++;if(invalid==='windowY')f.win.scrollY++;
  if(invalid==='workspace')f.workspace.scrollTop++;if(invalid==='overlay')f.state.overlay=true;
  if(invalid==='geometry')f.state.top++;if(invalid==='replaced')f.doc.scrollingElement={...f.root};
  f.scroll({target:f.doc});f.advance(400);assert.equal(f.state.actions,0,invalid);f.stop();
 }
});
test('a normal button click wins before the fast reserve and unrelated clicks remain untouched',()=>{
 for(const target of ['button','other']){
  const f=fixture();f.fire('touchstart');f.advance(35);f.fire('touchend');
  const event={target:target==='button'?f.button:{},clientX:30,clientY:720};f.events.get('click')(event);
  f.advance(400);assert.equal(f.state.actions,0);assert.equal(event.defaultPrevented,undefined);f.stop();
 }
});

test('fast installed iPhone fallback suppresses a late dialog click but preserves keyboard and fresh touches',()=>{
 for(const source of ['late','keyboard','new-touch']){
  const f=fixture();
  f.fire('touchstart');f.advance(35);f.fire('touchend');f.advance(80);assert.equal(f.state.actions,1);
  if(source==='new-touch')f.events.get('pointerdown')({pointerType:'mouse'});
  const event={target:{},detail:source==='keyboard'?0:1,clientX:30,clientY:720,cancelable:true,
    preventDefault(){this.defaultPrevented=true;},stopImmediatePropagation(){this.stopped=true;}};
  f.events.get('click')(event);assert.equal(Boolean(event.defaultPrevented),source==='late',source);f.stop();
 }
});

function mouseChain(f,{x=30,detail=1}={}){
 return ['mousedown','mouseup','click'].map(type=>{
  const event={target:{},detail,clientX:x,clientY:720,cancelable:true,
   preventDefault(){this.defaultPrevented=true;},stopImmediatePropagation(){this.stopped=true;}};
  f.events.get(type)(event);return event;
 });
}
test('fast reservation protects a newly opened scrim through the full old mouse chain until click',()=>{
 const f=fixture();f.fire('touchstart');f.advance(35);f.fire('touchend');f.advance(80);
 assert.equal(f.state.actions,1);
 for(const event of mouseChain(f)){
  assert.equal(event.defaultPrevented,true);assert.equal(event.stopped,true);
 }
 // The final old click releases the reservation, rather than consuming another click.
 for(const event of mouseChain(f)){assert(!event.defaultPrevented);assert(!event.stopped);}
 f.stop();
});
test('full mouse chains remain native for fresh input, keyboard, different coordinates and expired reservations',()=>{
 for(const source of ['pointer','touch','keydown','keyboard-click','elsewhere','expired']){
  const f=fixture();f.fire('touchstart');f.advance(35);f.fire('touchend');f.advance(80);
  if(source==='pointer')f.events.get('pointerdown')({pointerType:'mouse'});
  if(source==='touch')f.fire('touchstart');
  if(source==='keydown')f.events.get('keydown')({key:'Enter'});
  if(source==='expired')f.advance(800);
  for(const event of mouseChain(f,{x:source==='elsewhere'?130:30,detail:source==='keyboard-click'?0:1})){
   assert(!event.defaultPrevented,source);assert(!event.stopped,source);
  }
  f.stop();
 }
});
test('mouse down/up are never consumed before the fast reserve or on other platforms',()=>{
 for(const [installed,agent,wait] of [[true,'iPhone Safari',0],[false,'iPhone Safari',400],[true,'iPad Safari',400],[true,'Android Chrome',400]]){
  const f=fixture('navigation',installed,agent);f.fire('touchstart');f.advance(35);f.fire('touchend');f.advance(wait);
  const chain=mouseChain(f);
  for(const event of chain.slice(0,2)){assert(!event.defaultPrevented);assert(!event.stopped);}
  // The fake dialog target is unrelated to the original button in ordinary modes.
  assert(!chain[2].defaultPrevented);assert(!chain[2].stopped);f.stop();
 }
});
