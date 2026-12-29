import React,{useEffect,useRef,useState} from 'react';
import {Download,Pause,Play} from 'lucide-react';
import {watchPlayback} from './media-wait.js';

let currentVoice=null;
const clock=seconds=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');

export function VoicePlayback({message,canDownload}){
  const audio=useRef(null);
  const [playing,setPlaying]=useState(false),[elapsed,setElapsed]=useState(0);
  const [length,setLength]=useState(message.voice_note.duration_ms/1000),[canSeek,setCanSeek]=useState(false);
  const [failed,setFailed]=useState(false);
  const [generation,setGeneration]=useState(0);
  const url='/api/voice-note?message='+encodeURIComponent(message.seq);
  useEffect(()=>{
    const element=audio.current;
    const stop=watchPlayback(element,playbackFailed);
    return ()=>{
      stop();
      if(currentVoice===element)currentVoice=null;
      element.pause();
    };
  },[generation]);

  function playbackFailed(element){
    if(audio.current!==element)return;
    element.pause();pause(element);setCanSeek(false);setElapsed(0);setFailed(true);
    setGeneration(n=>n+1);
  }

  function pause(element){
    setPlaying(false);
    if(currentVoice===element)currentVoice=null;
  }
  function metadata(element){
    if(Number.isFinite(element.duration)&&element.duration>0)setLength(element.duration);
    setCanSeek(element.seekable.length>0||Number.isFinite(element.duration)&&element.duration>0);
  }
  async function toggle(){
    const element=audio.current;
    if(!element.paused&&!element.error&&!failed){
      element.pause();pause(element);
      if(element.readyState===0)setGeneration(n=>n+1);
      return;
    }
    if(currentVoice&&currentVoice!==element)currentVoice.pause();
    currentVoice=element;
    setFailed(false);
    // Some WebKit builds probe sources even with preload=none. Attach only on first play.
    if(!element.getAttribute('src'))element.src=url;
    try{await element.play();}
    catch(error){
      if(currentVoice===element&&error.name!=='AbortError')playbackFailed(element);
    }
  }
  function seek(event){
    const element=audio.current;
    if(!canSeek||!element)return;
    const next=Number(event.target.value);
    element.currentTime=next;
    setElapsed(element.currentTime);
  }
  const position=Math.min(elapsed,length);
  const total=clock(Math.ceil(length));
  const elapsedLabel=clock(position);
  return <div className={'voice-note'+(playing?' is-playing':'')}>
    <audio key={generation} ref={audio} preload="none"
      onLoadedMetadata={e=>metadata(e.currentTarget)} onDurationChange={e=>metadata(e.currentTarget)}
      onProgress={e=>metadata(e.currentTarget)}
      onPlay={e=>{
        const element=e.currentTarget;
        if(element.paused)return;
        if(currentVoice&&currentVoice!==element)currentVoice.pause();
        currentVoice=element;setPlaying(true);setFailed(false);
      }}
      onPause={e=>pause(e.currentTarget)} onTimeUpdate={e=>setElapsed(e.currentTarget.ended?0:e.currentTarget.currentTime)}
      onEnded={e=>{pause(e.currentTarget);setElapsed(0);}}
      onError={e=>playbackFailed(e.currentTarget)}/>
    <button type="button" className="voice-play" onClick={toggle}
      aria-label={playing?'Приостановить голосовое сообщение':'Воспроизвести голосовое сообщение'}>
      {playing?<Pause size={18} aria-hidden="true"/>:<Play size={18} aria-hidden="true"/>}
    </button>
    <div className="voice-content">
      <div className="voice-heading"><span className="voice-title">Голосовое сообщение</span>
        {canDownload&&!failed&&<a className="voice-download" href={url} download title="Скачать голосовое сообщение" aria-label="Скачать голосовое сообщение"><Download size={15} aria-hidden="true"/></a>}
      </div>
      <div className="voice-timeline" style={{'--voice-progress':(length?100*position/length:0)+'%'}}>
        <span className="voice-ticks" aria-hidden="true"/>
        <input type="range" className="voice-position" min="0" max={length} step="any" value={position} onChange={seek}
        disabled={!canSeek||failed} aria-label="Перемотка голосового сообщения" aria-valuetext={elapsedLabel+' из '+total}/>
      </div>
      <span className="voice-clock">{playing||position>0?elapsedLabel+' / ':''}<time dateTime={'PT'+Math.ceil(length)+'S'}>{total}</time></span>
    </div>
    {failed&&<div className="voice-error" role="status">Не удалось воспроизвести сообщение.
      {canDownload&&<a href={url} target="_blank" rel="noreferrer">Открыть аудиофайл</a>}</div>}
  </div>;
}
