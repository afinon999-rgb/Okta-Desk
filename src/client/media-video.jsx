import React,{useEffect,useRef,useState} from 'react';
import {Play} from 'lucide-react';
export function MediaVideo({src,label,onError,original=false}){
  const player=useRef(null),[opened,setOpened]=useState(false);
  useEffect(()=>()=>{const v=player.current;if(v?.hasAttribute('src')){v.pause();v.removeAttribute('src');v.load();}},[]);
  function play(){const v=player.current;setOpened(true);v.hidden=false;v.style.display='block';v.preload='auto';v.src=src;v.load();v.play().catch(e=>{if(!['AbortError','NotAllowedError'].includes(e.name))onError?.();});}
  return <>{!opened&&<button type="button" className="button secondary media-video-start" onClick={play}><Play size={18}/><span>Воспроизвести · {label}</span></button>}<video onContextMenu={original?undefined:e=>e.preventDefault()} controlsList={original?undefined:"nodownload"} ref={player} hidden={!opened} style={{display:opened?'block':'none'}} controls playsInline preload="none" aria-label={label} onError={event=>{if(event.currentTarget.error)onError?.();}}/></>;
}
