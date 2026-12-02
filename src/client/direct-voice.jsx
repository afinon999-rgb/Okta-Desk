import React,{useEffect,useRef,useState} from 'react';
import {AudioLines,FileAudio,LoaderCircle,Mic,RotateCcw,SendHorizontal,Square} from 'lucide-react';
import {voiceByteLimit,voiceDurationLimit} from '../voice-notes.js';
import {api,Dialog,FormError} from './ui.jsx';

import {captureMime,fileDuration,voiceFileMime} from './voice-capture.js';

export default function VoiceRecorder({topic,onClose,onSent}){
  const [phase,setPhase]=useState('idle'),[elapsed,setElapsed]=useState(0),[clip,setClip]=useState(null),[error,setError]=useState('');
  const current=useRef(null),alive=useRef(false),preview=useRef(''),sending=useRef(false),picker=useRef(null),metadata=useRef(null),player=useRef(null);
  const Recorder=window.MediaRecorder;
  const mime=captureMime(Recorder);
  const supported=Boolean(mime&&navigator.mediaDevices?.getUserMedia);
  function release(take){
    clearInterval(take.tick);clearTimeout(take.limit);
    take.stream?.getTracks().forEach(track=>track.stop());
  }
  function stop(take){
    if(take?.recorder?.state!=='recording')return;
    take.duration=Math.min(voiceDurationLimit,Math.round(performance.now()-take.started));
    setPhase('finishing');take.recorder.stop();release(take);
  }
  useEffect(()=>{
    alive.current=true;
    let active=true;
    // Opening this recorder is an explicit microphone button action. A late permission
    // answer still goes through the ownership/visibility checks in start().
    if(supported)queueMicrotask(()=>{if(active)start();});
    const hide=()=>{if(document.hidden&&current.current)stop(current.current);};
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      active=false;alive.current=false;metadata.current?.abort();document.removeEventListener('visibilitychange',hide);
      const take=current.current;current.current=null;
      if(take){if(take.recorder?.state==='recording')take.recorder.stop();release(take);}
      if(preview.current)URL.revokeObjectURL(preview.current);
    };
  },[]);
  async function start(){
    if(!supported||current.current||sending.current)return;
    const take={parts:[],bytes:0};current.current=take;setError('');setPhase('requesting');setElapsed(0);
    try{
      take.stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
      if(!alive.current||current.current!==take){release(take);return;}
      if(document.hidden)throw Error('Вернитесь в чат и начните запись снова.');
      const recorder=new Recorder(take.stream,{mimeType:mime,audioBitsPerSecond:48000});take.recorder=recorder;
      recorder.ondataavailable=({data})=>{
        if(current.current!==take||!data?.size)return;
        take.bytes+=data.size;
        if(take.bytes>voiceByteLimit){stop(take);return;}
        take.parts.push(data);
      };
      recorder.onerror=()=>{
        if(current.current!==take)return;
        current.current=null;release(take);setError('Запись прервалась. Проверьте микрофон и попробуйте снова.');setPhase('idle');
      };
      recorder.onstop=()=>{
        release(take);
        if(!alive.current||current.current!==take)return;
        current.current=null;
        const duration=take.duration??Math.min(voiceDurationLimit,Math.round(performance.now()-take.started));
        if(!take.bytes||!duration||take.bytes>voiceByteLimit){
          setError(take.bytes>voiceByteLimit?'Запись больше 4 МБ. Запишите более короткое сообщение.':'Запись пустая. Попробуйте ещё раз.');setPhase('idle');return;
        }
        const type=(recorder.mimeType||mime).split(';')[0],blob=new Blob(take.parts,{type});
        preview.current=URL.createObjectURL(blob);setClip({blob,url:preview.current,duration,token:crypto.randomUUID()});setPhase('preview');
      };
      recorder.start(250);take.started=performance.now();setPhase('recording');
      take.tick=setInterval(()=>setElapsed(Math.min(voiceDurationLimit,performance.now()-take.started)),1000);
      take.limit=setTimeout(()=>stop(take),voiceDurationLimit);
    }catch(e){
      release(take);if(!alive.current||current.current!==take)return;current.current=null;setPhase('idle');
      setError(['NotAllowedError','SecurityError'].includes(e.name)?'Доступ к микрофону закрыт. Разрешите его в настройках сайта или откройте чат в браузере.':e.name==='NotFoundError'?'Микрофон не найден. Подключите его или напишите сообщение.':'Не удалось начать запись. Проверьте микрофон и попробуйте снова.');
    }
  }
  async function selectFile(event){
    const file=event.target.files?.[0];event.target.value='';if(!file||sending.current||current.current||metadata.current)return;
    const type=voiceFileMime(file);
    if(!type||!file.size||file.size>voiceByteLimit){setError('Выберите запись M4A (AAC) или WebM (Opus) до 4 МБ.');return;}
    const url=URL.createObjectURL(file),controller=new AbortController();metadata.current=controller;setPhase('checking');setError('');
    try{const duration=await fileDuration(url,controller.signal);if(duration>voiceDurationLimit)throw Error('Выберите запись не длиннее двух минут.');
      if(!alive.current){URL.revokeObjectURL(url);return;}
      preview.current=url;setClip({blob:file.slice(0,file.size,type),url,duration,token:crypto.randomUUID(),fromFile:true});setPhase('preview');
    }catch(e){URL.revokeObjectURL(url);if(alive.current){setError(e.message);setPhase('idle');}}finally{metadata.current=null;}
  }
  function discard(){
    URL.revokeObjectURL(preview.current);preview.current='';setClip(null);setError('');setPhase('idle');
    if(supported&&!clip.fromFile)start();
  }
  async function send(){
    if(!clip||sending.current)return;sending.current=true;setPhase('sending');setError('');
    player.current?.pause();
    const form=new FormData();form.set('token',clip.token);form.set('duration_ms',String(clip.duration));
    form.set('file',clip.blob,clip.blob.type==='audio/mp4'?'voice.m4a':'voice.webm');
    try{await api('voice-message?'+new URLSearchParams({topic:topic.id}),form);if(alive.current)onSent();}
    catch(e){if(alive.current){setError(e.message);setPhase('preview');}}finally{sending.current=false;}
  }
  const seconds=clip?Math.ceil(clip.duration/1000):Math.floor(elapsed/1000);
  const clock=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  const status={idle:'Запись с микрофона',requesting:'Ждём доступа к микрофону…',recording:'Идёт запись',finishing:'Готовим запись…',checking:'Проверяем файл…',preview:'Готово к прослушиванию',sending:'Отправляем…'}[phase];
  const working=['requesting','finishing','checking','sending'].includes(phase);
  return <Dialog title="Голосовое сообщение" onClose={()=>{if(!sending.current)onClose();}}><div className="dm-tools dm-recorder">
    <p className="dm-to">Кому · <strong>{topic.title}</strong></p>
    {(supported||phase!=='idle')&&<div className={'dm-capture'+(phase==='recording'?' is-recording':'')}>
      <span className="dm-capture-icon" aria-hidden="true">{working?<LoaderCircle className="spin" size={24}/>:clip?<AudioLines size={24}/>:<Mic size={24}/>}</span>
      <div className="dm-capture-info"><span role="status">{status}</span><strong className="dm-clock">{clock}</strong></div>
      {phase==='recording'&&<progress aria-label="Длительность записи" aria-valuetext={clock+' из 2:00'} max={voiceDurationLimit} value={elapsed}/>}
    </div>}
    {phase==='recording'&&<><small>До двух минут. После остановки можно прослушать запись.</small>
      <div className="dm-buttons"><button type="button" className="button secondary" onClick={onClose}>Отменить</button>
        <button className="button primary" type="button" onClick={()=>stop(current.current)}><Square size={15} fill="currentColor" aria-hidden="true"/>Остановить запись</button></div></>}
    {phase==='idle'&&supported&&<button className="button primary" type="button" onClick={start}><Mic size={18} aria-hidden="true"/>Начать запись</button>}
    {phase==='idle'&&<>
      {!supported&&<p>На этом устройстве можно отправить готовую аудиозапись.</p>}
      <input type="file" accept="audio/*" capture="user" ref={picker} hidden aria-label="Аудиозапись с устройства" onChange={selectFile}/>
      <button type="button" className="button secondary" onClick={()=>picker.current?.click()}><FileAudio size={18} aria-hidden="true"/>Выбрать аудиозапись</button>
      <small>M4A (AAC) или WebM (Opus), до двух минут и 4 МБ</small></>}
    {clip&&<><audio ref={player} aria-label="Прослушать свою запись" controls preload="metadata" src={clip.url}/>
      <div className="dm-buttons"><button type="button" className="button secondary" disabled={phase==='sending'} onClick={discard}><RotateCcw size={16} aria-hidden="true"/>{clip.fromFile?'Убрать запись':'Записать заново'}</button>
        <button type="button" className="button primary" disabled={phase==='sending'} onClick={send}><SendHorizontal size={16} aria-hidden="true"/>{phase==='sending'?'Отправляем…':'Отправить'}</button></div></>}
    <FormError message={error}/>
  </div></Dialog>;
}
