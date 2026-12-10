import {readDeviceSetting,writeDeviceSetting} from './mobile-settings.js';
import {useCallback,useEffect,useRef,useState} from 'react';

function chime(ctx){
  if(ctx?.state!=='running')return false;
  try{
    const osc=ctx.createOscillator(),vol=ctx.createGain(),now=ctx.currentTime;
    osc.type='sine';osc.frequency.setValueAtTime(790,now);osc.frequency.setValueAtTime(985,now+.065);
    vol.gain.setValueAtTime(.001,now);vol.gain.exponentialRampToValueAtTime(.07,now+.013);vol.gain.exponentialRampToValueAtTime(.001,now+.19);
    osc.connect(vol);vol.connect(ctx.destination);osc.onended=()=>{osc.disconnect();vol.disconnect();};osc.start(now);osc.stop(now+.2);
    return true;
  }catch{return false;}
}

export function useChatSound(viewer){
  const key=viewer?.id&&['brew','fest'].includes(viewer.active_format)?'okta-chat-sound/'+viewer.id:'';
  const [enabled,setEnabled]=useState(true),audio=useRef(null),allow=useRef(false);
  const unlock=useCallback(async()=>{
    const Audio=window.AudioContext||window.webkitAudioContext;
    if(!Audio||!allow.current)return;
    try{
      const ctx=audio.current||(audio.current=new Audio());
      if(ctx.state!=='running')await ctx.resume();
      return ctx;
    }catch{}
  },[]);
  useEffect(()=>{
    const on=!!key&&readDeviceSetting(key)!=='off';
    allow.current=on;setEnabled(on);
    if(!key)return;
    // Touch screens grant user activation on tap completion; pointerdown alone misses that on iOS.
    const gestures=['click','touchend','keydown'];
    for(const gesture of gestures)document.addEventListener(gesture,unlock,{capture:true,passive:true});
    const visibility=()=>{
      const ctx=audio.current;
      if(!ctx)return;
      if(document.hidden){if(ctx.state==='running')ctx.suspend().catch(()=>{});}
      else if(allow.current&&ctx.state!=='running')unlock();
    };
    document.addEventListener('visibilitychange',visibility);
    const sync=e=>{if(e.key===key){allow.current=e.newValue!=='off';setEnabled(allow.current);}};
    window.addEventListener('storage',sync);
    return ()=>{
      for(const gesture of gestures)document.removeEventListener(gesture,unlock,true);
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('storage',sync);allow.current=false;
      const ctx=audio.current;audio.current=null;ctx?.close?.().catch(()=>{});
    };
  },[key,unlock]);
  const play=useCallback((seq,channel='chat')=>{
    if(!key||!allow.current||document.hidden)return;
    const marker=key+(channel==='chat'?'/last':'/last-'+channel);
    try{if(Number(localStorage.getItem(marker))>=seq)return;}catch{}
    if(chime(audio.current)){
      try{localStorage.setItem(marker,String(seq));}catch{}
    }
  },[key]);
  function toggle(){
    allow.current=!allow.current;setEnabled(allow.current);
    writeDeviceSetting(key,allow.current?'on':'off');
    if(allow.current)unlock();
  }
  async function test(){
    const ctx=await unlock();
    if(!document.hidden&&allow.current&&ctx===audio.current)return chime(ctx);
    return false;
  }
  return {enabled,toggle,play,test};
}
