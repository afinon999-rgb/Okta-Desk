import {writeChatMessage} from './chat-request.js';
import React,{useEffect,useRef,useState} from 'react';
import {FileAudio,Mic,RotateCcw,SendHorizontal,Square,Trash2,X} from 'lucide-react';
import {voiceByteLimit,voiceDurationLimit} from '../voice-notes.js';
import {FormError,IconButton} from './ui.jsx';

import {captureMime,fileDuration,voiceFileMime} from './voice-capture.js';

export default function VoiceRecorder({topic,press,replyTo,replyPart,onClose,onSent}){
  const transfer=useRef(null);
  const [phase,setPhase]=useState('idle'),[elapsed,setElapsed]=useState(0),[clip,setClip]=useState(null),[error,setError]=useState('');
  const current=useRef(null),alive=useRef(false),preview=useRef(''),sending=useRef(false),picker=useRef(null),metadata=useRef(null),player=useRef(null);
  const [held,setHeld]=useState(Boolean(press?.held&&!press.result)),wave=useRef(null),stopButton=useRef(null);
  const Recorder=window.MediaRecorder;
  const mime=captureMime(Recorder);
  const supported=Boolean(mime&&navigator.mediaDevices?.getUserMedia);
  function release(take){
    clearInterval(take.tick);clearTimeout(take.limit);
    take.stream?.getTracks().forEach(track=>{if(track.readyState!=='ended')track.stop();});
    if(take.context){take.context.close().catch(()=>{});take.context=null;}
  }
  function attachMeter(take){
    const Context=window.AudioContext||window.webkitAudioContext;
    if(!Context)return;
    try{
      const ctx=new Context();take.context=ctx;
      const analyser=ctx.createAnalyser();analyser.fftSize=256;
      take.input=ctx.createMediaStreamSource(take.stream);take.input.connect(analyser);
      const samples=new Uint8Array(analyser.fftSize),history=new Float32Array(34);
      const canvas=wave.current,draw=canvas?.getContext('2d');
      if(!draw)return;
      const color=getComputedStyle(canvas).color;
      take.meter=()=>{
        analyser.getByteTimeDomainData(samples);
        let peak=0;for(const value of samples)peak=Math.max(peak,Math.abs(value-128)/128);
        history.copyWithin(0,1);history[history.length-1]=peak;
        draw.clearRect(0,0,canvas.width,canvas.height);draw.fillStyle=color;
        history.forEach((value,i)=>{const h=2+Math.min(1,value*2)*28;draw.fillRect(i*6,(32-h)/2,3,h);});
      };
    }catch{/* Recording also works on devices without an audio level meter. */}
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
    const gesture=action=>{
      setHeld(false);
      if(action==='lock')return;
      const take=current.current;
      if(action==='send'&&!document.hidden&&take?.recorder?.state==='recording'&&performance.now()-take.started>=300){
        take.sendOnStop=true;stop(take);
      }else onClose();
    };
    if(press)press.notify=gesture;
    if(press?.result&&press.result!=='lock')onClose();
    else if(supported)queueMicrotask(()=>{if(active)start();});
    function escape(event){if(event.key==='Escape'&&!sending.current){event.preventDefault();onClose();}}
    document.addEventListener('keydown',escape);
    const hide=()=>{if(document.hidden&&current.current)stop(current.current);};
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      active=false;alive.current=false;transfer.current?.abort();if(press)press.notify=null;document.removeEventListener('keydown',escape);metadata.current?.abort();document.removeEventListener('visibilitychange',hide);
      const take=current.current;current.current=null;
      if(take){if(take.recorder?.state==='recording')take.recorder.stop();release(take);}
      if(preview.current)URL.revokeObjectURL(preview.current);
    };
  },[]);
  useEffect(()=>{
    if(phase==='recording'&&!press?.held)stopButton.current?.focus({preventScroll:true});
  },[phase,press]);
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
        preview.current=URL.createObjectURL(blob);
        const recorded={blob,url:preview.current,duration,token:crypto.randomUUID()};
        setClip(recorded);setPhase('preview');setHeld(false);
        if(take.sendOnStop&&!document.hidden)send(recorded);
      };
      recorder.start(250);take.started=performance.now();setPhase('recording');
      attachMeter(take);
      take.tick=setInterval(()=>{
        take.meter?.();
        setElapsed(Math.floor(Math.min(voiceDurationLimit,performance.now()-take.started)/1000)*1000);
      },140);
      take.limit=setTimeout(()=>stop(take),voiceDurationLimit);
    }catch(e){
      release(take);if(!alive.current||current.current!==take)return;current.current=null;setPhase('idle');
      setError(['NotAllowedError','SecurityError'].includes(e.name)?(/OktaDesk\//.test(navigator.userAgent)?'Откройте настройки Android → Приложения → Okta-Desk → Разрешения → Микрофон.':'Разрешите микрофон для браузера в настройках устройства и для этого сайта в браузере. Затем нажмите «Начать запись».'):e.name==='NotFoundError'?'Микрофон не найден. Подключите его или напишите сообщение.':'Не удалось начать запись. Проверьте микрофон и попробуйте снова.');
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
  async function send(recorded=clip){
    if(!recorded||sending.current)return;sending.current=true;setPhase('sending');setError('');
    player.current?.pause();
    const controller=new AbortController();transfer.current=controller;
    try{
      const form=new FormData();form.set('token',recorded.token);form.set('duration_ms',String(recorded.duration));
      if(replyTo)form.set('reply_to',String(replyTo));
      if(Number.isInteger(replyPart))form.set('reply_part',String(replyPart));
      form.set('file',recorded.blob,recorded.blob.type==='audio/mp4'?'voice.m4a':'voice.webm');
      await writeChatMessage('voice-message?'+new URLSearchParams({topic:topic.id}),form,{signal:controller.signal});
      if(alive.current)onSent();
    }
    catch(e){if(alive.current){setError(e.message);setPhase('preview');}}finally{transfer.current=null;sending.current=false;}
  }
  const seconds=clip?Math.ceil(clip.duration/1000):Math.floor(elapsed/1000);
  const clock=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  const status={idle:'Запись с микрофона',requesting:'Ждём доступа к микрофону…',recording:'Идёт запись',finishing:'Готовим запись…',checking:'Проверяем файл…',preview:'Готово к прослушиванию',sending:'Отправляем…'}[phase];
  const busy=phase==='sending';
  return <section className="voice-strip" aria-label="Голосовое сообщение">
    <div className="voice-capture-line">
      <IconButton icon={clip||phase==='recording'?Trash2:X} label="Отменить запись" disabled={busy} onClick={onClose}/>
      <div className="voice-meter">
        <span className={'voice-live-state'+(phase==='recording'?' is-recording':'')} role="status">{status}</span>
        <span className="voice-timer">{clock}</span>
        <canvas aria-hidden="true" ref={wave} width="204" height="32" hidden={phase!=='recording'}/>
      </div>
      {phase==='recording'&&<>
        <button ref={stopButton} type="button" className="voice-action" aria-label="Остановить запись" title="Остановить и прослушать" onClick={()=>stop(current.current)}><Square size={16} fill="currentColor"/></button>
        <button type="button" className="voice-action primary" aria-label="Отправить голосовое сообщение" onClick={()=>{
          const take=current.current;if(take){take.sendOnStop=true;stop(take);}
        }}><SendHorizontal size={20}/></button>
      </>}
      {clip&&<button type="button" className="voice-action primary" disabled={busy} aria-label="Отправить голосовое сообщение" onClick={()=>send()}><SendHorizontal size={20}/></button>}
    </div>
    {held&&phase==='recording'&&<small className="voice-guidance">Отпустите для отправки · влево для отмены · вверх для фиксации</small>}
    {clip&&<div className="voice-preview"><audio ref={player} aria-label="Прослушать свою запись" controls preload="metadata" src={clip.url}/>
      <IconButton icon={RotateCcw} label={clip.fromFile?'Убрать запись':'Записать заново'} disabled={busy} onClick={discard}/></div>}
    {phase==='idle'&&<div className="voice-fallback">
      {supported&&<button type="button" className="button secondary" onClick={start}><Mic size={17}/>Начать запись</button>}
      <input type="file" accept="audio/*" capture="user" ref={picker} hidden aria-label="Аудиозапись с устройства" onChange={selectFile}/>
      {(!supported||error)&&<button type="button" className="button secondary" onClick={()=>picker.current?.click()}><FileAudio size={17}/>Диктофон устройства</button>}
      <small>M4A или WebM, до двух минут и 4 МБ</small></div>}
    <FormError message={error}/>
  </section>;
}
