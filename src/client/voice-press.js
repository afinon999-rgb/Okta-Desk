import {useEffect,useRef} from 'react';

// Keep the press on the thread while the microphone button becomes the recorder.
export function useVoicePress(open){
  const current=useRef(null),ignoreClickUntil=useRef(0);
  useEffect(()=>()=>current.current?.dispose(),[]);
  function pointerDown(event){
    if(!event.isPrimary||event.button!==0||current.current)return;
    const {pointerId,clientX,clientY}=event.nativeEvent;
    const thread=event.currentTarget.closest('.thread');
    const press={held:false,result:'',notify:null};
    current.current=press;
    const timer=setTimeout(()=>{
      press.held=true;
      try{thread.setPointerCapture(pointerId);}catch{/* The browser can release a cancelled touch. */}
      open();
    },260);
    function dispose(){
      clearTimeout(timer);
      window.removeEventListener('pointermove',move,true);
      window.removeEventListener('pointerup',up,true);
      window.removeEventListener('pointercancel',cancel,true);
      window.removeEventListener('blur',cancel);
      if(thread.hasPointerCapture?.(pointerId))thread.releasePointerCapture(pointerId);
      if(current.current===press)current.current=null;
    }
    function finish(action){
      if(press.held){
        ignoreClickUntil.current=performance.now()+500;
        press.result=action;
        press.notify?.(action);
      }
      dispose();
    }
    function move(e){
      if(e.pointerId!==pointerId||!press.held)return;
      if(clientX-e.clientX>64)finish('cancel');
      else if(clientY-e.clientY>58)finish('lock');
    }
    function up(e){if(e.pointerId===pointerId)finish('send');}
    function cancel(e){if(e.pointerId==null||e.pointerId===pointerId)finish('cancel');}
    press.dispose=dispose;
    window.addEventListener('pointermove',move,true);
    window.addEventListener('pointerup',up,true);
    window.addEventListener('pointercancel',cancel,true);
    window.addEventListener('blur',cancel);
  }
  return {current,button:{onPointerDown:pointerDown,onClick:()=>{
    if(performance.now()>ignoreClickUntil.current)open();
  },onContextMenu:e=>e.preventDefault()}};
}
