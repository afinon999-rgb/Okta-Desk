import {guardTopicGesture} from './topic-gesture-guard.js';
import {appleTouchBrowser} from './apple-chat-back.js';
import {safeNavigationButtons,watchSafeNavigationTaps} from './safe-navigation-tap.js';

// Use the same buttons as a tap so routing, roles and nested tabs stay in sync.
const scopeSelector='[data-swipe-scope],main,dialog,[role="dialog"]';
const tabSelector='[data-swipe-tabs]';
const passive={passive:true,capture:true},active={passive:false,capture:true};
const controls=group=>Array.from(group.children).filter(el=>el.matches('button:enabled')&&el.getClientRects().length);
const selected=el=>el.matches('[aria-current="page"],[aria-pressed="true"],[aria-selected="true"]');

function tabGroup(target,row){
  if(target.closest('input,textarea,select,[contenteditable="true"],video,audio,[role="slider"],.thread'))return;
  const strip=target.closest(tabSelector);
  if(!strip&&(target.closest('a,form,summary,[role="button"],.group-topic-list')||
    (!row&&target.closest('button,.thread-open'))))return;
  const scope=target.closest(scopeSelector);
  if(scope?.querySelector('[data-swipe-draft="true"]'))return;
  // A swipe on an overflowing tab strip selects its neighbour; tables and other
  // horizontal scrollers outside the strip retain their own gestures.
  if(strip)return strip;
  if(!scope||window.getSelection()?.type==='Range')return;
  for(let el=target;el&&el!==scope;el=el.parentElement){
    if(el.scrollWidth>el.clientWidth+2&&/auto|scroll/.test(getComputedStyle(el).overflowX))return;
  }
  // Rows occupy most of the list. Only the visible conversation modes own
  // their swipes, never the region selector or a filter inside the page.
  if(row)return scope.querySelector('.chat-modes[data-swipe-tabs]');
  return Array.from(scope.querySelectorAll(tabSelector)).find(group=>group.closest(scopeSelector)===scope&&controls(group).length>1);
}
export function watchSectionSwipes(){
  const stopTaps=watchSafeNavigationTaps(document,appleTouchBrowser()?safeNavigationButtons:'.mobile-nav button,.thread-head .mobile-back');
  let gesture;
  function reset(){
    gesture=null;
    document.removeEventListener('touchmove',move,active);
  }
  function next(dx){
    const tabs=controls(gesture.group),index=tabs.indexOf(gesture.current);
    return index>=0&&selected(gesture.current)?tabs[index+(dx<0?1:-1)]:null;
  }
  function start(event){
    reset();
    const touch=event.touches[0];
    if(event.touches.length!==1||window.visualViewport?.scale>1.02)return;
    const row=event.target.closest?.('.room-results button.chat-list-row');
    const group=event.target.closest&&tabGroup(event.target,row);
    if(!group)return;
    const tabs=controls(group),current=tabs.find(selected);
    if(tabs.length<2||!current)return;
    const button=appleTouchBrowser()&&event.target.closest('button:enabled');
    const tapped=button&&button.parentElement===group?button:null;
    const edge=touch.clientX<28||touch.clientX>innerWidth-28;
    if(edge&&!tapped)return;
    const list=row?.closest('.room-results');
    gesture={group,current,tapped,edge,row,list,scrollTop:list?.scrollTop,started:event.timeStamp,x:touch.clientX,y:touch.clientY,id:touch.identifier,scrollY:window.scrollY};
    document.addEventListener('touchmove',move,active);
  }
  function move(event){
    const touch=event.touches[0];
    if(!gesture||event.touches.length!==1||touch.identifier!==gesture.id)return reset();
    const dx=touch.clientX-gesture.x,dy=Math.abs(touch.clientY-gesture.y);
    if(Math.hypot(dx,dy)>8)gesture.tapped=null;
    if((gesture.edge&&!gesture.tapped)||(dy>10&&dy*1.35>=Math.abs(dx)))return reset();
    if(Math.abs(dx)<12||Math.abs(dx)<dy*1.75)return;
    if(!next(dx))return reset();
    if(event.cancelable)event.preventDefault();
  }
  function end(event){
    const touch=event.changedTouches[0];
    if(!gesture||event.touches.length||touch.identifier!==gesture.id||!gesture.group.isConnected||
      Math.abs(window.scrollY-gesture.scrollY)>10||window.visualViewport?.scale>1.02)return reset();
    const dx=touch.clientX-gesture.x,dy=Math.abs(touch.clientY-gesture.y);
    // Safari can deliver a full horizontal drag with only its start and end
    // available to the page, or with a non-cancelable move.
    const {group,row,list,scrollTop}=gesture;
    // A held row may already have opened its own menu before touchend.
    if(row&&(!row.isConnected||Math.abs(list.scrollTop-scrollTop)>10||
      document.querySelector('.chat-topic-menu,dialog[open],[role="dialog"][aria-modal="true"]')))return reset();
    // Safari sometimes ends a stationary touch without generating a click.
    // Use the ordinary button action once. Scrolls, long presses and pinches stay native.
    const tapped=gesture.tapped;
    const tap=tapped&&!tapped.disabled&&!event.defaultPrevented&&event.cancelable&&
      Math.hypot(dx,dy)<=8&&event.timeStamp-gesture.started<550&&
      tapped.contains(document.elementFromPoint(touch.clientX,touch.clientY));
    const button=tap?tapped:!gesture.edge&&Math.abs(dx)>=48&&Math.abs(dx)>dy*1.75&&next(dx);
    reset();
    if(!button)return;
    if(event.cancelable)event.preventDefault();
    if(row)guardTopicGesture(row);
    button.click();
    if(group.isConnected&&group.scrollWidth>group.clientWidth+2){
      const strip=group.getBoundingClientRect(),tab=button.getBoundingClientRect();
      if(tab.left<strip.left)group.scrollLeft+=tab.left-strip.left;
      else if(tab.right>strip.right)group.scrollLeft+=tab.right-strip.right;
    }
  }
  document.addEventListener('touchstart',start,passive);
  document.addEventListener('touchend',end,active);
  document.addEventListener('touchcancel',reset,passive);
  window.addEventListener('pagehide',reset);
  return ()=>{
    stopTaps();reset();
    document.removeEventListener('touchstart',start,passive);
    document.removeEventListener('touchend',end,active);
    document.removeEventListener('touchcancel',reset,passive);
    window.removeEventListener('pagehide',reset);
  };
}
