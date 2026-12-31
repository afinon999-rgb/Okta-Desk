import React,{useEffect,useRef,useState} from 'react';
import {webViewCode} from './android-client.js';
import {watchMedia} from './section-diagnostics.js';
import {MediaCover} from './media-cover.jsx';

export function MediaVideo({src,label,original=false,className=''}){
  const report=useRef(null),[noImage,setNoImage]=useState(false);
  const player=useRef(null),[opened,setOpened]=useState(false),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const video=player.current;
    return ()=>{if(video.hasAttribute('src')){video.pause();video.removeAttribute('src');video.load();}};
  },[]);
  function play(){
    // Safari needs the source and play() inside the same user gesture.
    const video=player.current;
    report.current=watchMedia('mediaPlayer');setNoImage(false);
    setFailed(false);setOpened(true);
    video.hidden=false;video.style.display='block';video.src=src;
    video.play().catch(error=>{
      if(player.current===video&&!['AbortError','NotAllowedError'].includes(error.name))setFailed(true);
    });
  }
  function inspectFrame({currentTarget:video}){
    if(video.videoWidth&&video.videoHeight)setNoImage(false);
    else if(!video.paused&&video.readyState>=2){
      setNoImage(true);report.current?.('noFrames');
    }
  }
  function playbackError({currentTarget:video}){
    if(!video.error||!video.hasAttribute('src'))return;
    if([3,4].includes(video.error.code))report.current?.('decodeFailed');
    if(video.error.code===2)report.current?.('network');
    setFailed(true);
  }
  return <>
    {noImage&&!failed&&<span role="status">Браузер воспроизводит запись без изображения. Откройте её в другом проигрывателе.</span>}
    {(noImage||failed)&&original&&src.startsWith('/api/support/')&&(webViewCode()>0?
      <span>Чтобы скачать запись, откройте это обращение в браузере.</span>:
      <a href={src} className="text-button" download>Скачать запись</a>)}
    {failed&&<span role="alert">Не удалось воспроизвести видео.</span>}
    {(!opened||failed)&&<button type="button" className={'media-video-start '+className} aria-label={(failed?'Повторить воспроизведение':'Воспроизвести')+' · '+label} onClick={play}>
      <MediaCover video/>
    </button>}
    <video className={className} onContextMenu={original?undefined:e=>e.preventDefault()} controlsList={original?undefined:"nodownload"}
      ref={player} hidden={!opened||failed} style={{display:opened&&!failed?'block':'none'}} controls playsInline
      preload="none" aria-label={label} onPlaying={inspectFrame} onResize={inspectFrame} onError={playbackError}/>
  </>;
}
