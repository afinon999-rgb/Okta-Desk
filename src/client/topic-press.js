import {useEffect,useRef} from 'react';
import {appleTouchBrowser} from './apple-chat-back.js';

import {guardTopicGesture} from './topic-gesture-guard.js';

export function useTopicPress(onOpen,onMenu){
  const tap=useRef(null);
  const press=useRef(null),suppress=useRef(false),releaseGuard=useRef(null);
  function stopPress(){clearTimeout(press.current?.timer);press.current=null;}
  useEffect(()=>()=>{stopPress();releaseGuard.current?.();},[]);
  const target=useRef(null);
  useEffect(()=>{
    const button=target.current;
    const prevent=event=>event.preventDefault();
    button.addEventListener('selectstart',prevent);
    return ()=>button.removeEventListener('selectstart',prevent);
  },[]);
  function showMenu(){
    stopPress();tap.current=null;suppress.current=true;
    const selection=window.getSelection();
    if(selection&&!selection.isCollapsed&&target.current?.closest('.chat-layout,.thread')?.contains(selection.anchorNode))selection.removeAllRanges();
    releaseGuard.current=guardTopicGesture(target.current);
    onMenu();
  }
  function startPress(e){
    suppress.current=false;if(e.pointerType==='mouse'||!e.isPrimary)return;
    stopPress();press.current={x:e.clientX,y:e.clientY,timer:setTimeout(showMenu,400)};
  }
  function movePress(e){if(press.current&&Math.hypot(e.clientX-press.current.x,e.clientY-press.current.y)>8)stopPress();}
  function open(event){
    if(!suppress.current||event?.detail===0)onOpen();
  }
  function startTap(event) {
    suppress.current=false;
    tap.current=null;
    if(event.touches.length!==1)stopPress();
    if (!appleTouchBrowser() || event.touches.length!==1) return;
    const finger=event.touches[0];
    tap.current={id:finger.identifier,x:finger.clientX,y:finger.clientY,at:event.timeStamp};
  }
  function sameFinger(finger) {
    const start=tap.current;
    return start && finger && finger.identifier===start.id &&
      Math.hypot(finger.clientX-start.x,finger.clientY-start.y)<=8;
  }
  function moveTap(event) {
    if (event.touches.length!==1 || !sameFinger(event.touches[0])) tap.current=null;
  }
  function finishTap(event) {
    // Releasing a held row must not generate a mouse press on the new dialog.
    if (suppress.current) {
      if (event.cancelable) event.preventDefault();
      tap.current=null;
      return;
    }
    // Safari can deliver a stationary touch to the button without synthesizing click.
    const finger=event.changedTouches[0];
    const completed=!event.touches.length && !event.defaultPrevented && event.cancelable &&
      sameFinger(finger) && event.timeStamp-tap.current.at<600 &&
      event.currentTarget.contains(document.elementFromPoint(finger.clientX,finger.clientY));
    tap.current=null;
    if (!completed) return;
    event.preventDefault();
    releaseGuard.current=guardTopicGesture(target.current);
    open();
  }
  return {ref:target,'aria-haspopup':'dialog',onPointerDown:startPress,onPointerMove:movePress,
    onPointerUp:stopPress,onPointerCancel:stopPress,onPointerLeave:stopPress,onClick:open,
    onTouchStart:startTap,onTouchMove:moveTap,onTouchEnd:finishTap,onTouchCancel:()=>{tap.current=null;stopPress();},
    onDragStart:event=>event.preventDefault(),
    onContextMenu:event=>{event.preventDefault();showMenu();},
    onKeyDown:event=>{if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){event.preventDefault();showMenu();}}
  };
}
