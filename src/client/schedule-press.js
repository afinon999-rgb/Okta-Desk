import {useLayoutEffect,useRef} from 'react';
import {guardTopicGesture} from './topic-gesture-guard.js';

const holdMs=400;

// Keep native button activation for a tap, Enter, Space and assistive technology.
// Neither the timer nor pointerup submits a message.
export function useSchedulePress(enabled,open){
  const active=useRef(null),release=useRef(null),suppress=useRef(false);
  const latest=useRef(open);
  latest.current=open;
  function cancel(){
    const press=active.current;
    if(!press)return;
    press.stop();
    suppress.current=true;
    release.current=guardTopicGesture(press.button,'.schedule-dialog');
  }
  useLayoutEffect(()=>{if(!enabled)cancel();},[enabled]);
  useLayoutEffect(()=>()=>{active.current?.stop();release.current?.();},[]);
  function hold(){
    if(!active.current)return;
    const {button}=active.current;
    cancel();
    if(button.isConnected&&!button.disabled&&!document.hidden)latest.current();
  }
  function start(e){
    if(!e.isPrimary||e.button!==0)return;
    suppress.current=false;
    const {currentTarget:button,pointerId,clientX,clientY,timeStamp}=e;
    const timer=setTimeout(hold,holdMs);
    const moved=event=>Math.hypot(event.clientX-clientX,event.clientY-clientY)>8;
    const move=event=>{if(event.pointerId===pointerId&&moved(event))cancel();};
    function up(event){
      if(event.pointerId!==pointerId)return;
      if(moved(event))cancel();
      else if(event.timeStamp-timeStamp>=holdMs)hold();
      else stop();
    }
    // Capture outside the button as well, including a second finger and interruption.
    const events={pointermove:move,pointerup:up,pointercancel:cancel,pointerdown:cancel,
      keydown:cancel,blur:event=>{if(event.target===window)cancel();},visibilitychange:cancel};
    function stop(){
      clearTimeout(timer);
      active.current=null;
      for(const [type,fn] of Object.entries(events))window.removeEventListener(type,fn,true);
    }
    active.current={button,stop};
    for(const [type,fn] of Object.entries(events))window.addEventListener(type,fn,true);
  }
  return enabled?{
    title:'Удерживайте, чтобы отправить позже',
    'aria-description':'Удерживайте для отложенной отправки или нажмите клавиши Shift и F10.',
    'aria-keyshortcuts':'Shift+F10',
    onPointerDown:start,
    onPointerLeave:cancel,
    onClick:e=>{if(suppress.current&&e.detail!==0)e.preventDefault();},
    onContextMenu:e=>{
      e.preventDefault();
      if(active.current)hold();
      else if(e.nativeEvent.pointerType!=='touch')open();
    },
    onKeyDown:e=>{
      if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();open();}
    }
  }:{};
}
