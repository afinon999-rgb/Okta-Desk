import React,{useEffect,useRef,useState} from 'react';
import {MediaCover} from './media-cover.jsx';

export function MediaVideo({src,label,original=false,className=''}){
  const player=useRef(null),[opened,setOpened]=useState(false),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const video=player.current;
    return ()=>{if(video.hasAttribute('src')){video.pause();video.removeAttribute('src');video.load();}};
  },[]);
  function play(){
    // Safari needs the source and play() inside the same user gesture.
    const video=player.current;
    setFailed(false);setOpened(true);
    video.hidden=false;video.style.display='block';video.src=src;
    video.play().catch(error=>{
      if(player.current===video&&!['AbortError','NotAllowedError'].includes(error.name))setFailed(true);
    });
  }
  return <>
    {failed&&<span role="alert">Не удалось воспроизвести видео.</span>}
    {(!opened||failed)&&<button type="button" className={'media-video-start '+className} aria-label={(failed?'Повторить воспроизведение':'Воспроизвести')+' · '+label} onClick={play}>
      <MediaCover video/>
    </button>}
    <video className={className} onContextMenu={original?undefined:e=>e.preventDefault()} controlsList={original?undefined:"nodownload"}
      ref={player} hidden={!opened||failed} style={{display:opened&&!failed?'block':'none'}} controls playsInline
      preload="none" aria-label={label} onError={event=>{if(event.currentTarget.error)setFailed(true);}}/>
  </>;
}
