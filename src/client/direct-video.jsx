import React,{useEffect,useRef,useState} from 'react';
import {videoByteLimit,videoDurationLimit,videoNames} from '../video-notes.js';
import {webViewCode} from './android-client.js';
import {api,Dialog,FormError} from './ui.jsx';

const recordTypes=['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/webm;codecs=vp8,opus','video/mp4'];
const usableType=file=>{
  const declared=file.type.split(';')[0].toLowerCase();
  if(Object.hasOwn(videoNames,declared))return declared;
  if(declared&&declared!=='application/octet-stream')return '';
  return Object.keys(videoNames).find(type=>file.name.toLowerCase().endsWith(videoNames[type].slice(videoNames[type].lastIndexOf('.'))));
};
function release(take){
  if(!take)return;
  clearInterval(take.tick);clearTimeout(take.limit);
  take.stream?.getTracks().forEach(track=>track.stop());
}
function selectedDuration(url,signal){
  return new Promise((resolve,reject)=>{
    const video=document.createElement('video');video.preload='metadata';video.muted=true;video.playsInline=true;
    function finish(seconds){
      clearTimeout(timer);signal.removeEventListener('abort',cancel);
      video.onloadedmetadata=video.onseeked=video.ondurationchange=video.onerror=null;
      video.removeAttribute('src');video.load();
      if(Number.isFinite(seconds)&&seconds>0)resolve(Math.ceil(seconds*1000));
      else reject(Error('Не удалось прочитать длительность. Запишите видео камерой или выберите другой файл.'));
    }
    const cancel=()=>finish(NaN),timer=setTimeout(cancel,10000);
    signal.addEventListener('abort',cancel,{once:true});video.onerror=cancel;
    video.onloadedmetadata=()=>{
      if(Number.isFinite(video.duration)&&video.duration>0){finish(video.duration);return;}
      // Live WebM often omits Duration. A local seek reads its final timestamp without playing the file.
      video.ondurationchange=()=>{if(Number.isFinite(video.duration)&&video.duration>0)finish(video.duration);};
      video.onseeked=()=>finish(Number.isFinite(video.duration)?video.duration:video.currentTime);
      try{video.currentTime=videoDurationLimit/1000+1;}catch{cancel();}
    };
    video.src=url;
  });
}
export default function VideoRecorder({topic,onClose,onSent}){
  const [phase,setPhase]=useState('idle'),[elapsed,setElapsed]=useState(0),[clip,setClip]=useState(null),[error,setError]=useState('');
  const current=useRef(null),alive=useRef(false),objectUrl=useRef(''),checking=useRef(null),sending=useRef(false),live=useRef(null);
  const camera=useRef(null),library=useRef(null);
  const mime=recordTypes.find(type=>window.MediaRecorder?.isTypeSupported?.(type));
  const embedded=webViewCode(),canRecord=!embedded&&mime&&navigator.mediaDevices?.getUserMedia;
  function stop(take){
    if(take?.recorder?.state!=='recording')return;
    take.duration=Math.min(videoDurationLimit,Math.max(1,Math.round(performance.now()-take.started)));
    take.recorder.stop();release(take);
  }
  useEffect(()=>{
    alive.current=true;
    const hide=()=>{
      if(!document.hidden)return;
      const take=current.current;
      if(take?.recorder)stop(take);
      else if(take){current.current=null;release(take);setPhase('idle');}
    };
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      alive.current=false;document.removeEventListener('visibilitychange',hide);checking.current?.abort();
      const take=current.current;current.current=null;
      if(take?.recorder?.state==='recording')take.recorder.stop();
      release(take);if(objectUrl.current)URL.revokeObjectURL(objectUrl.current);
    };
  },[]);
  function ready(blob,type,duration,url){
    objectUrl.current=url;setClip({blob,type,duration,url,token:crypto.randomUUID()});setPhase('preview');
  }
  async function record(){
    if(current.current||sending.current||checking.current)return;
    const take={parts:[],bytes:0};current.current=take;setError('');setPhase('requesting');setElapsed(0);
    try{
      take.stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'user'},width:{ideal:480},height:{ideal:480}},audio:true});
      if(!alive.current||current.current!==take){release(take);return;}
      if(document.hidden)throw Error();
      const recorder=new MediaRecorder(take.stream,{mimeType:mime,videoBitsPerSecond:1100000,audioBitsPerSecond:64000});
      take.recorder=recorder;take.started=performance.now();
      recorder.ondataavailable=({data})=>{
        if(current.current!==take||!data?.size)return;
        take.bytes+=data.size;
        if(take.bytes>videoByteLimit)stop(take);else take.parts.push(data);
      };
      recorder.onstop=()=>{
        release(take);if(!alive.current||current.current!==take)return;current.current=null;
        if(!take.bytes||take.bytes>videoByteLimit){setPhase('idle');setError('Выберите более короткую запись до 15 МБ.');return;}
        const type=(recorder.mimeType||mime).split(';')[0],blob=new Blob(take.parts,{type});
        ready(blob,type,take.duration||Math.min(videoDurationLimit,Math.max(1,Math.round(performance.now()-take.started))),URL.createObjectURL(blob));
      };
      recorder.onerror=()=>{if(current.current!==take)return;current.current=null;release(take);setPhase('idle');setError('Запись прервалась. Попробуйте ещё раз или выберите видео.');};
      recorder.start(250);setPhase('recording');
      if(live.current)live.current.srcObject=take.stream;
      take.tick=setInterval(()=>setElapsed(Math.min(60,Math.floor((performance.now()-take.started)/1000))),200);
      take.limit=setTimeout(()=>stop(take),videoDurationLimit);
    }catch(e){
      release(take);if(!alive.current||take!==current.current)return;current.current=null;setPhase('idle');
      setError(e.name==='NotAllowedError'?'Доступ к камере или микрофону закрыт. Разрешите его в настройках сайта или выберите готовое видео.':'Не удалось открыть камеру. Используйте камеру устройства или выберите готовое видео.');
    }
  }
  async function select(event){
    const file=event.target.files?.[0];event.target.value='';
    if(!file||current.current||checking.current||sending.current)return;
    const type=usableType(file);setError('');
    if(!type||!file.size||file.size>videoByteLimit){setError('Выберите MP4, MOV или WebM до 15 МБ.');return;}
    const task=new AbortController(),url=URL.createObjectURL(file);checking.current=task;setPhase('checking');
    try{
      const duration=await selectedDuration(url,task.signal);
      if(duration>videoDurationLimit+250)throw Error('Выберите видео до одной минуты.');
      if(task.signal.aborted||!alive.current){URL.revokeObjectURL(url);return;}
      ready(file,type,Math.min(videoDurationLimit,duration),url);
    }catch(e){URL.revokeObjectURL(url);if(alive.current&&!task.signal.aborted){setError(e.message);setPhase('idle');}}
    finally{if(checking.current===task)checking.current=null;}
  }
  function reset(){
    URL.revokeObjectURL(objectUrl.current);objectUrl.current='';setClip(null);setError('');setPhase('idle');
  }
  async function send(){
    if(!clip||sending.current)return;
    sending.current=true;setPhase('sending');setError('');
    const form=new FormData();
    form.set('file',clip.blob.type===clip.type?clip.blob:clip.blob.slice(0,clip.blob.size,clip.type),videoNames[clip.type]);
    form.set('duration_ms',String(clip.duration));form.set('token',clip.token);
    try{await api('video-message?topic='+encodeURIComponent(topic.id),form);if(alive.current)onSent();}
    catch(e){if(alive.current){setError(e.message);setPhase('preview');}}
    finally{sending.current=false;}
  }
  return <Dialog title="Видеокружок" onClose={()=>{if(!sending.current)onClose();}}>
    <div className="video-recorder" data-update-sensitive>
      <input type="file" accept="video/*" capture="user" aria-label="Снять видеокружок камерой устройства" hidden ref={camera} onChange={select}/>
      <input type="file" accept="video/mp4,video/quicktime,video/webm,.mov,.webm,.mp4" aria-label="Выбрать видео для видеокружка" hidden ref={library} onChange={select}/>
      {phase==='idle'&&<><p>До одной минуты и 15 МБ. Перед отправкой можно посмотреть запись.</p>
        <div className="button-row">{canRecord?<button type="button" className="button primary" onClick={record}>Записать видеокружок</button>:<button type="button" className="button primary" onClick={()=>camera.current.click()}>{embedded&&embedded<13?'Выбрать запись с устройства':'Открыть камеру'}</button>}
        <button type="button" className="button secondary" onClick={()=>library.current.click()}>Выбрать видео</button></div>
        {canRecord&&error&&<button type="button" className="text-button" onClick={()=>camera.current.click()}>Камера устройства</button>}
        {embedded>0&&embedded<13&&<p className="muted">Снимите видео камерой телефона и выберите его здесь. В Chrome можно записать прямо в чате.</p>}</>}
      {(phase==='requesting'||phase==='recording')&&<><video className="round-video live-video" ref={live} autoPlay muted playsInline aria-label="Предпросмотр камеры"/>
        {phase==='requesting'?<p role="status">Ожидаем разрешения на камеру и микрофон…</p>:<><span>{elapsed} из 60 с</span><button type="button" className="button primary" onClick={()=>stop(current.current)}>Остановить запись</button></>}</>}
      {phase==='checking'&&<p role="status">Проверяем видео…</p>}
      {clip&&<><video className="round-video" src={clip.url} controls playsInline aria-label="Просмотреть видеокружок перед отправкой"/>
        <div className="button-row"><button type="button" className="button primary" disabled={sending.current} onClick={send}>{sending.current?'Отправляем…':'Отправить видеокружок'}</button>
        <button type="button" className="button secondary" disabled={sending.current} onClick={reset}>Выбрать заново</button></div></>}
      <FormError message={error}/>
    </div>
  </Dialog>;
}
