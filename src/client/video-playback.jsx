import React,{useEffect,useRef,useState} from 'react';
import {Pause,Play} from 'lucide-react';

let currentVideo=null;
export function VideoPlayback({message}){
  const player=useRef(null),[playing,setPlaying]=useState(false),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const video=player.current;
    return ()=>{if(currentVideo===video)currentVideo=null;video.pause();};
  },[]);
  async function toggle(){
    const video=player.current;if(!video)return;
    if(!video.paused){video.pause();return;}
    if(currentVideo&&currentVideo!==video)currentVideo.pause();
    currentVideo=video;
    if(!video.getAttribute('src'))video.src='/api/video-note?message='+encodeURIComponent(message.seq);
    else if(failed)video.load();
    setFailed(false);
    try{await video.play();}catch{setFailed(true);}
  }
  return <div className="video-note"><button type="button" className="round-video video-toggle" onClick={toggle}
    aria-label={playing?'Приостановить видеокружок':'Воспроизвести видеокружок'}>
    <video ref={player} playsInline preload="none" onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)} onError={()=>setFailed(true)}/>
    <span aria-hidden="true">{playing?<Pause size={21}/>:<Play size={21}/>}</span></button>
    <small>{failed?'Не удалось воспроизвести. Нажмите ещё раз.':'Видеокружок · '+Math.ceil(message.video_note.duration_ms/1000)+' с'}</small>
  </div>;
}
