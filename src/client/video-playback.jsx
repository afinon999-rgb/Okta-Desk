import React,{useEffect,useRef,useState} from 'react';
import {Play} from 'lucide-react';
import {watchPlayback} from './media-wait.js';

let currentVideo=null;
export function VideoPlayback({message}){
  const player=useRef(null),[playing,setPlaying]=useState(false),[failed,setFailed]=useState(false);
  const [generation,setGeneration]=useState(0);
  const source='/api/video-note?message='+encodeURIComponent(message.seq);
  useEffect(()=>{
    const video=player.current;
    const stop=watchPlayback(video,playbackFailed);
    return ()=>{stop();if(currentVideo===video)currentVideo=null;video.pause();};
  },[generation]);
  function playbackFailed(video){
    if(player.current!==video)return;
    if(currentVideo===video)currentVideo=null;
    video.pause();
    setPlaying(false);setFailed(true);
    // WebKit can leave paused=false and keep a failed decoder even after
    // load(). Replace only the media node. Wait for a tap before fetching.
    setGeneration(n=>n+1);
  }
  async function toggle(){
    const video=player.current;if(!video)return;
    if(!video.paused&&!video.error){
      video.pause();
      if(currentVideo===video)currentVideo=null;
      setPlaying(false);
      if(video.readyState===0)setGeneration(n=>n+1);
      return;
    }
    if(currentVideo&&currentVideo!==video)currentVideo.pause();
    currentVideo=video;
    if(!video.getAttribute('src'))video.src=source;
    setFailed(false);
    try{await video.play();}
    catch(error){
      if(error.name!=='AbortError'&&currentVideo===video)playbackFailed(video);
    }
  }
  return <div className="video-note"><button type="button" className="round-video video-toggle" onClick={toggle}
    aria-label={playing?'Приостановить видеокружок':'Воспроизвести видеокружок'}>
    <video key={generation} ref={player} src={generation===0?source:undefined} playsInline preload="metadata"
      onPlay={event=>{if(!event.currentTarget.paused)setPlaying(true);}} onPause={()=>setPlaying(false)}
      onEnded={()=>setPlaying(false)} onError={event=>playbackFailed(event.currentTarget)}/>
    {!playing&&<span aria-hidden="true"><Play size={22} fill="currentColor"/></span>}</button>
    <small>{failed?'Не удалось воспроизвести. Нажмите ещё раз.':'Видеокружок · '+Math.ceil(message.video_note.duration_ms/1000)+' с'}</small>
  </div>;
}
