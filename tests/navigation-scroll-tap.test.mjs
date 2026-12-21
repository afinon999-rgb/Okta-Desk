import test from 'node:test';
import assert from 'node:assert/strict';
import {watchSafeNavigationTaps} from '../src/client/safe-navigation-tap.js';

function fixture(scope='navigation'){
 const events=new Map(),timers=new Map();let timerId=0;
 const workspace={isConnected:true,scrollTop:160,scrollLeft:0,contains:()=>scope==='inside'};
 const state={now:0,actions:0,top:700,overlay:false,current:workspace};
 const button={isConnected:true,disabled:false,type:'button',getAttribute:()=>null,matches:()=>true,
  closest:selector=>selector==='button'?button:selector==='.mobile-nav,.board-header'&&scope!=='other'?{}:null,
  contains:node=>node===button,getBoundingClientRect:()=>({left:0,top:state.top,width:100,height:50}),
  dispatchEvent:event=>{event.target=button;events.get('click')?.(event);if(!event.defaultPrevented)state.actions++;}};
 const win={performance:{now:()=>state.now},visualViewport:{scale:1,addEventListener(){},removeEventListener(){}},addEventListener(){},removeEventListener(){},
  setTimeout:(fn,delay)=>{timers.set(++timerId,{fn,at:state.now+delay});return timerId;},clearTimeout:id=>timers.delete(id),
  MouseEvent:class{constructor(type,values){Object.assign(this,values,{type,defaultPrevented:false});}preventDefault(){this.defaultPrevented=true;}stopImmediatePropagation(){}}};
 const doc={defaultView:win,hidden:false,addEventListener:(type,fn)=>events.set(type,fn),removeEventListener:type=>events.delete(type),
  getElementById:id=>id==='main-workspace'?state.current:null,elementFromPoint:()=>state.overlay?{}:button};
 const stop=watchSafeNavigationTaps(doc),point={identifier:1,clientX:30,clientY:720};
 const fire=type=>events.get(type)?.({target:button,timeStamp:state.now,defaultPrevented:false,touches:type==='touchend'?[]:[point],changedTouches:[point]});
 const advance=ms=>{state.now+=ms;for(const [id,timer] of [...timers])if(timer.at<=state.now){timers.delete(id);timer.fn();}};
 return {state,workspace,fire,advance,scroll:event=>events.get('scroll')(event),stop};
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
