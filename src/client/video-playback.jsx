import React,{useEffect,useRef,useState} from 'react';
import {Play} from 'lucide-react';

let currentVideo=null;
export function VideoPlayback({message}){
  const player=useRef(null),[playing,setPlaying]=useState(false),[failed,setFailed]=useState(false);
  const source='/api/video-note?message='+encodeURIComponent(message.seq);
  useEffect(()=>{
    const video=player.current;
    return ()=>{if(currentVideo===video)currentVideo=null;video.pause();};
  },[]);
  async function toggle(){
    const video=player.current;if(!video)return;
    if(!video.paused){video.pause();return;}
    if(currentVideo&&currentVideo!==video)currentVideo.pause();
    currentVideo=video;
    if(!video.getAttribute('src'))video.src=source;
    else if(failed)video.load();
    setFailed(false);
    try{await video.play();}catch{setFailed(true);}
  }
  return <div className="video-note"><button type="button" className="round-video video-toggle" onClick={toggle}
    aria-label={playing?'Приостановить видеокружок':'Воспроизвести видеокружок'}>
    <video ref={player} src={source} playsInline preload="metadata" onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)} onError={()=>{setFailed(true);setPlaying(false);}}/>
    {!playing&&<span aria-hidden="true"><Play size={22} fill="currentColor"/></span>}</button>
    <small>{failed?'Не удалось воспроизвести. Нажмите ещё раз.':'Видеокружок · '+Math.ceil(message.video_note.duration_ms/1000)+' с'}</small>
  </div>;
}
