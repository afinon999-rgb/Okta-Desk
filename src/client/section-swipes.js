// Use the same buttons as a tap so routing, roles and nested tabs stay in sync.
const scopeSelector='[data-swipe-scope],main,dialog,[role="dialog"]';
const tabSelector='[data-swipe-tabs]';
const passive={passive:true,capture:true},active={passive:false,capture:true};
const controls=group=>Array.from(group.children).filter(el=>el.matches('button:enabled')&&el.getClientRects().length);
const selected=el=>el.matches('[aria-current="page"],[aria-pressed="true"],[aria-selected="true"]');

function tabGroup(target){
  if(target.closest('input,textarea,select,[contenteditable="true"],video,audio,[role="slider"],.thread'))return;
  const strip=target.closest(tabSelector);
  if(!strip&&target.closest('a,button,form,summary,[role="button"],.thread-open'))return;
  const scope=target.closest(scopeSelector);
  if(!scope||scope.querySelector('[data-swipe-draft="true"]'))return;
  for(let el=target;el&&el!==scope;el=el.parentElement){
    if(el.scrollWidth>el.clientWidth+2&&/auto|scroll/.test(getComputedStyle(el).overflowX))return;
  }
  return strip||Array.from(scope.querySelectorAll(tabSelector)).find(group=>group.closest(scopeSelector)===scope&&controls(group).length>1);
}
export function watchSectionSwipes(){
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
    if(event.touches.length!==1||touch.clientX<28||touch.clientX>innerWidth-28||window.visualViewport?.scale>1.02||window.getSelection()?.isCollapsed===false)return;
    const group=event.target.closest&&tabGroup(event.target);
    if(!group)return;
    const tabs=controls(group),current=tabs.find(selected);
    if(tabs.length<2||!current)return;
    gesture={group,current,x:touch.clientX,y:touch.clientY,id:touch.identifier,claimed:false};
    document.addEventListener('touchmove',move,active);
  }
  function move(event){
    const touch=event.touches[0];
    if(!gesture||event.touches.length!==1||touch.identifier!==gesture.id)return reset();
    const dx=touch.clientX-gesture.x,dy=Math.abs(touch.clientY-gesture.y);
    if(dy>10&&dy*1.35>=Math.abs(dx))return reset();
    if(Math.abs(dx)<12||Math.abs(dx)<dy*1.75)return;
    if(!event.cancelable||!next(dx))return reset();
    event.preventDefault();
    gesture.claimed=event.defaultPrevented;
  }
  function end(event){
    const touch=event.changedTouches[0];
    if(!gesture||!gesture.claimed||event.touches.length||touch.identifier!==gesture.id||!gesture.group.isConnected)return reset();
    const dx=touch.clientX-gesture.x,dy=Math.abs(touch.clientY-gesture.y);
    const button=Math.abs(dx)>=48&&Math.abs(dx)>dy*1.75&&next(dx);
    reset();
    if(button){if(event.cancelable)event.preventDefault();button.click();}
  }
  document.addEventListener('touchstart',start,passive);
  document.addEventListener('touchend',end,active);
  document.addEventListener('touchcancel',reset,passive);
  window.addEventListener('pagehide',reset);
  return ()=>{
    reset();
    document.removeEventListener('touchstart',start,passive);
    document.removeEventListener('touchend',end,active);
    document.removeEventListener('touchcancel',reset,passive);
    window.removeEventListener('pagehide',reset);
  };
}
