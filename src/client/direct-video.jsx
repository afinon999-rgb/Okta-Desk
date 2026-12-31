import {watchMedia} from './section-diagnostics.js';
import {writeChatMessage} from './chat-request.js';
import {prepareUploadFile} from './upload-file.js';
import {fileType} from '../collections.js';
import React,{useEffect,useRef,useState} from 'react';
import {videoByteLimit,videoDurationLimit,videoNames} from '../video-notes.js';
import {webViewCode} from './android-client.js';
import {onAppleMobile} from './apple-install.jsx';
import {Dialog,FormError} from './ui.jsx';

const recordTypes=['video/mp4;codecs=avc1,mp4a.40.2','video/webm;codecs=vp8,opus','video/mp4','video/webm'];
function startRecorder(stream,types){
  // An advertised codec may still fail with the device's actual camera and microphone.
  // Let the browser select its native encoder if it rejects the suggested formats.
  for(const mimeType of types){
    try{
      const recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:1100000,audioBitsPerSecond:64000});
      if(mimeType.startsWith('video/mp4'))recorder.start();
      else recorder.start(1000);
      return recorder;
    }catch(error){if(error.name!=='NotSupportedError'&&error.name!=='TypeError')throw error;}
  }
  const recorder=new MediaRecorder(stream);
  recorder.start();
  return recorder;
}
const usableType=file=>{
  const declared=fileType(file.name,file.type);
  if(Object.hasOwn(videoNames,declared))return declared;
  if(declared&&declared!=='application/octet-stream')return '';
  return Object.keys(videoNames).find(type=>file.name.toLowerCase().endsWith(videoNames[type].slice(videoNames[type].lastIndexOf('.'))));
};
function release(take){
  if(!take)return;
  clearInterval(take.tick);clearTimeout(take.limit);clearTimeout(take.flush);
  take.stream?.getTracks().forEach(track=>track.stop());
}
function selectedDuration(url,signal){
  return new Promise((resolve,reject)=>{
    // WebKit can wait indefinitely for metadata alone on fragmented MP4. This is
    // a size-checked local file, so let it read the complete container.
    const video=document.createElement('video');video.preload='auto';video.muted=true;video.playsInline=true;
    function finish(seconds){
      clearTimeout(timer);signal.removeEventListener('abort',cancel);
      video.onloadedmetadata=video.onseeked=video.ondurationchange=video.onerror=null;
      video.removeAttribute('src');video.load();
      if(Number.isFinite(seconds)&&seconds>0)resolve(Math.ceil(seconds*1000));
      else reject(Error('Не удалось прочитать длительность. Запишите видео ещё раз.'));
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
    video.src=url;video.load();
  });
}
export default function VideoRecorder({topic,press,replyTo,replyPart,onClose,onSent,onUnavailable}){
  const transfer=useRef(null);
  const [phase,setPhase]=useState('idle'),[elapsed,setElapsed]=useState(0),[clip,setClip]=useState(null),[error,setError]=useState('');
  const current=useRef(null),alive=useRef(false),objectUrl=useRef(''),checking=useRef(null),sending=useRef(false),live=useRef(null);
  const camera=useRef(null);
  const [held,setHeld]=useState(Boolean(press?.held&&!press.result&&!onAppleMobile()));
  // Offer inline recording only where both capture and encoding are available.
  // The system camera remains available if an advertised encoder cannot finalize a file.
  const cameraLabel=onAppleMobile()?'Открыть камеру':'Камера устройства';
  const embedded=webViewCode(),canRecord=!embedded&&typeof window.MediaRecorder==='function'&&Boolean(navigator.mediaDevices?.getUserMedia);
  function stop(take){
    if(take?.recorder?.state!=='recording')return;
    take.duration=Math.min(videoDurationLimit,Math.max(1,Math.round(performance.now()-take.started)));
    clearInterval(take.tick);clearTimeout(take.limit);setPhase('finishing');
    // Safari can still be writing the first MP4 fragment. Keep its input tracks
    // alive until the final data and stop events, including for very short clips.
    take.flush=setTimeout(()=>{
      if(current.current!==take)return;
      current.current=null;release(take);setPhase('idle');setError('Запись не сохранилась. Откройте камеру устройства и повторите.');
    },10000);
    take.recorder.stop();
  }
  useEffect(()=>{
    alive.current=true;
    function gesture(result){
      setHeld(false);
      if(result==='cancel'){onClose();return;}
      if(result==='send'){
        const take=current.current;
        if(take?.recorder)stop(take);
        else if(take){current.current=null;release(take);onClose();}
      }
    }
    let active=true;
    if(press?.file)queueMicrotask(()=>{if(active)select(press.file);});
    else if(press&&canRecord&&!onAppleMobile()){
      press.notify=gesture;
      if(press.result==='send'||press.result==='cancel')onClose();
      else queueMicrotask(()=>{if(active&&(!press.result||press.result==='lock'))record();});
    }
    const hide=()=>{
      if(!document.hidden)return;
      const take=current.current;
      if(take?.recorder){stop(take);take.stream?.getTracks().forEach(track=>track.stop());}
      else if(take){current.current=null;release(take);setPhase('idle');}
    };
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      active=false;alive.current=false;transfer.current?.abort();if(press)press.notify=null;document.removeEventListener('visibilitychange',hide);checking.current?.abort();
      const take=current.current;current.current=null;
      if(take?.recorder?.state==='recording')take.recorder.stop();
      release(take);if(objectUrl.current)URL.revokeObjectURL(objectUrl.current);
    };
  },[]);
  useEffect(()=>{
    if(phase==='recording'&&live.current&&current.current?.stream)live.current.srcObject=current.current.stream;
  },[phase]);
  function ready(blob,type,duration,url){
    objectUrl.current=url;setClip({blob,type,duration,url,token:crypto.randomUUID()});setPhase('preview');
  }
  async function record(){
    if(!canRecord||document.hidden||current.current||sending.current||checking.current)return;
    const report=watchMedia('cameraCapture');
    const take={parts:[],bytes:0};current.current=take;setError('');setPhase('requesting');setElapsed(0);
    try{
      take.stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'user'},width:{ideal:480},height:{ideal:480}},audio:true});
      if(!alive.current||current.current!==take){release(take);return;}
      if(document.hidden)throw Error();
      const types=recordTypes.filter(type=>MediaRecorder.isTypeSupported?.(type));
      const recorder=startRecorder(take.stream,types);
      take.recorder=recorder;take.started=performance.now();
      recorder.ondataavailable=({data})=>{
        if(current.current!==take||!data?.size)return;
        take.bytes+=data.size;
        if(take.bytes>videoByteLimit)stop(take);else take.parts.push(data);
      };
      recorder.onstop=async()=>{
        release(take);if(!alive.current||current.current!==take)return;current.current=null;
        if(!take.bytes){setPhase('idle');setError('Камера вернула пустую запись. Попробуйте ещё раз или откройте камеру устройства.');return;}
        if(take.bytes>videoByteLimit){setPhase('idle');setError('Выберите более короткую запись до 24 МБ.');return;}
        const type=(take.parts[0].type||recorder.mimeType||'').split(';')[0].toLowerCase();
        if(!Object.hasOwn(videoNames,type)){setPhase('idle');setError('Формат записи не поддерживается. Откройте камеру устройства.');return;}
        const blob=new Blob(take.parts,{type});
        // Do not offer Send for an empty or unfinished local container, including Safari MP4.
        const task=new AbortController(),url=URL.createObjectURL(blob);checking.current=task;setPhase('checking');
        try{
          const duration=await selectedDuration(url,task.signal);
          if(duration>videoDurationLimit+250)throw Error();
          if(task.signal.aborted||!alive.current){URL.revokeObjectURL(url);return;}
          ready(blob,type,Math.min(videoDurationLimit,duration),url);
        }catch{
          URL.revokeObjectURL(url);
          if(alive.current&&!task.signal.aborted){setPhase('idle');setError('Запись не готова к просмотру. Нажмите «'+cameraLabel+'».');}
        }finally{if(checking.current===task)checking.current=null;}
      };
      recorder.onerror=()=>{if(current.current!==take)return;report('recorderFailed');current.current=null;release(take);setPhase('idle');setError('Запись прервалась. Попробуйте камеру устройства.');};
      setPhase('recording');
      take.tick=setInterval(()=>setElapsed(Math.min(videoDurationLimit/1000,Math.floor((performance.now()-take.started)/1000))),200);
      take.limit=setTimeout(()=>stop(take),videoDurationLimit);
    }catch(e){
      release(take);if(!alive.current||take!==current.current)return;current.current=null;setPhase('idle');
      report(['NotAllowedError','SecurityError'].includes(e.name)?'permissionDenied':'recorderFailed');
      setError(['NotAllowedError','SecurityError'].includes(e.name)?'Браузер не получил доступ к камере или микрофону. Нажмите «'+cameraLabel+'». Для записи в чате разрешите оба доступа в настройках браузера и сайта.':take.stream?'Браузер не смог запустить видеозапись. Нажмите «'+cameraLabel+'».':'Не удалось открыть камеру или микрофон. Попробуйте камеру устройства.');
    }
  }
  async function select(file){

    if(!file||current.current||checking.current||sending.current)return;
    if(objectUrl.current)reset();
    setPhase('checking');setError('');
    let type;
    try{
      const prepared=await prepareUploadFile(file);
      if(!alive.current)return;
      file=prepared.file;type=usableType(file);
    }catch{
      if(!alive.current)return;
      if(file===press?.file&&onUnavailable){onUnavailable();return;}
      setError('Не удалось прочитать видео. Повторите запись.');setPhase('idle');return;
    }
    if(!type||!file.size||file.size>videoByteLimit){setError('Нужна запись MP4, MOV или WebM до 24 МБ.');setPhase('idle');return;}
    const task=new AbortController(),url=URL.createObjectURL(file);checking.current=task;setPhase('checking');
    try{
      const duration=await selectedDuration(url,task.signal);
      if(duration>videoDurationLimit+250)throw Error('Выберите видео до двух минут.');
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
    const controller=new AbortController();transfer.current=controller;
    try{
      const form=new FormData();
      form.set('file',clip.blob.type===clip.type?clip.blob:clip.blob.slice(0,clip.blob.size,clip.type),videoNames[clip.type]);
      if(replyTo)form.set('reply_to',String(replyTo));
      if(Number.isInteger(replyPart))form.set('reply_part',String(replyPart));
      form.set('duration_ms',String(clip.duration));form.set('token',clip.token);
      await writeChatMessage('video-message?topic='+encodeURIComponent(topic.id),form,{signal:controller.signal});
      if(alive.current)onSent();
    }
    catch(e){if(alive.current){setError(e.message);setPhase('preview');}}
    finally{transfer.current=null;sending.current=false;}
  }
  return <Dialog title="Видеокружок" onClose={()=>{if(!sending.current)onClose();}}>
    <div className="video-recorder" data-update-sensitive>
      <input type="file" accept="video/*" capture="user" aria-label="Снять видеокружок камерой устройства" hidden ref={camera} onChange={event=>{const file=event.target.files?.[0];event.target.value='';select(file);}}/>
      {phase==='idle'&&<><p>До двух минут и 24 МБ. Перед отправкой можно посмотреть запись.</p>
        <div className="button-row">{canRecord?<button type="button" className="button primary" onClick={record}>Записать видеокружок</button>:<button type="button" className="button primary" onClick={()=>camera.current.click()}>{embedded&&embedded<13?'Выбрать запись с устройства':'Открыть камеру'}</button>}
        </div>
        {canRecord&&<button type="button" className="text-button" aria-label={cameraLabel} onClick={()=>camera.current.click()}>{cameraLabel}</button>}
        {embedded>0&&embedded<13&&<p className="muted">Снимите видео камерой телефона и выберите его здесь. В Chrome можно записать прямо в чате.</p>}</>}
      {['requesting','recording','finishing'].includes(phase)&&<><span className="round-video-frame"><video className="round-video live-video" ref={live} autoPlay muted playsInline aria-label="Предпросмотр камеры"/></span>
        {phase==='requesting'&&<p role="status">Ожидаем разрешения на камеру и микрофон…</p>}
        {phase==='recording'&&<><span>{elapsed} из {videoDurationLimit/1000} с</span><progress value={elapsed} max={videoDurationLimit/1000} aria-label="Длительность записи"/>{held&&<small>Отпустите для просмотра, сдвиньте влево для отмены или вверх для продолжения записи.</small>}<button type="button" className="button primary" onClick={()=>stop(current.current)}>Остановить запись</button></>}
        {phase==='finishing'&&<p role="status">Сохраняем запись…</p>}</>}
      {phase==='checking'&&<p role="status">Проверяем видео…</p>}
      {clip&&<><span className="round-video-frame"><video className="round-video" src={clip.url} controls playsInline aria-label="Просмотреть видеокружок перед отправкой"/></span>
        <div className="button-row"><button type="button" className="button primary" disabled={sending.current} onClick={send}>{sending.current?'Отправляем…':'Отправить видеокружок'}</button>
        <button type="button" className="button secondary" disabled={sending.current} onClick={()=>{
          if(press?.file||!canRecord)camera.current.click();
          else{reset();if(!onAppleMobile())record();}
        }}>Записать заново</button></div></>}
      <FormError message={error}/>
    </div>
  </Dialog>;
}
