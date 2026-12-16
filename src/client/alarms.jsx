import {readDeviceSetting,writeDeviceSetting} from './mobile-settings.js';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import { BellRing, Bell, Volume2, Clock3 } from 'lucide-react';
import {branchLabel} from '../collections.js';
import { assigned,onDay,cafeDay,taskUnix } from '../shared.js';
import { FormError } from './ui.jsx';
import {notificationWorker} from './push-subscription.js';
const memory=new Map();
export function forgetAlarmSettings(id){memory.delete('smena.alarm.'+id);memory.delete('smena.alarm.'+id+'.seen');}
function get(k){return readDeviceSetting(k)??memory.get(k);}
function save(k,v){memory.set(k,v);return writeDeviceSetting(k,v);}
export function useAlarms(data,alert){
  const viewerId=data?.viewer?.id||'',key='smena.alarm.'+viewerId;
  const [enabled,setEnabled]=useState(false),[system,setSystem]=useState(false),audio=useRef(null);
  const registration=useRef(null);
  useEffect(()=>{setEnabled(!!viewerId&&get(key)==='yes');setSystem('Notification' in window&&Notification.permission==='granted');},[key,viewerId]);
  useEffect(()=>{
    registration.current=enabled&&system&&navigator.serviceWorker?notificationWorker(navigator.serviceWorker).catch(()=>null):null;
    return ()=>{registration.current=null;};
  },[enabled,system]);
  const chime=useCallback(()=>{
    try{const ctx=audio.current;if(!ctx||ctx.state!=='running')return;
      for(const [offset,hz] of [[0,660],[.2,880],[.52,660]]){const osc=ctx.createOscillator(),amp=ctx.createGain(),t=ctx.currentTime+offset;osc.type='sine';osc.frequency.value=hz;amp.gain.setValueAtTime(.001,t);amp.gain.exponentialRampToValueAtTime(.19,t+.018);amp.gain.exponentialRampToValueAtTime(.001,t+.22);osc.connect(amp).connect(ctx.destination);osc.start(t);osc.stop(t+.24);}
    }catch{}
  },[]);
  const armAudio=useCallback(async()=>{
    const A=window.AudioContext||window.webkitAudioContext;if(!A)return;
    try{if(!audio.current)audio.current=new A();if(audio.current.state==='suspended')await audio.current.resume();}catch{}
  },[]);
  useEffect(()=>{if(!enabled)return;const wake=()=>{void armAudio();};document.addEventListener('pointerdown',wake,{once:true});return()=>document.removeEventListener('pointerdown',wake);},[enabled,armAudio]);
  async function toggle(){
    if(enabled){save(key,'no');setEnabled(false);return;}
    await armAudio();chime();save(key,'yes');setEnabled(true);
    if('Notification' in window){try{setSystem(await Notification.requestPermission()==='granted');}catch{setSystem(false);}}
  }
  useEffect(()=>{
    if(!enabled||!data)return;
    let timer;
    function tick(){
      clearTimeout(timer);
      const now=Date.now(),day=cafeDay(now);if(data.day!==day)return;
      const seenKey=key+'.seen';let seen;try{seen=JSON.parse(get(seenKey)||'{}');}catch{seen={};}
      if(seen.day!==day)seen={day,items:[]};
      let nextTime=Infinity;
      for(const t of data.tasks){if(!assigned(t,data.viewer)||!onDay(t,day)||data.completions.some(c=>c.task_id===t.id))continue;
        const due=taskUnix(day,t.time),tag=t.id+':'+t.time;
        if(seen.items.includes(tag)||!Number.isFinite(due))continue;
        if(due>now){nextTime=Math.min(nextTime,due);continue;}
        if(now-due>=90000)continue;
        seen.items.push(tag);save(seenKey,JSON.stringify(seen));chime();alert(t);
        if(registration.current&&Notification.permission==='granted'){
          registration.current.then(reg=>{
            const privateScreen=document.hidden||document.getElementById('root')?.hidden;
            const title=privateScreen?'Напоминание Okta-Desk':t.title;
            const body=privateScreen?'Откройте приложение, чтобы посмотреть задачу.':branchLabel(t.branch)+' · '+t.time+' МСК';
            return reg?.showNotification(title,{body,tag:'smena-'+tag,icon:'/app-192.png?v=octopus-a-white-18',badge:'/desk-badge-96.png?v=octopus-a-white-18',data:{path:'/#tasks/'+encodeURIComponent(t.id)+'?'+new URLSearchParams({day,...(t.branch?{branch:t.branch}:{})})}});
          }).catch(()=>{});
        }
      }
      if(Number.isFinite(nextTime))timer=setTimeout(tick,Math.max(0,nextTime-Date.now()));
    }
    const resume=()=>{if(!document.hidden)tick();};
    tick();document.addEventListener('visibilitychange',resume);
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',resume);};
  },[data,enabled,key,chime,alert]);
  return {enabled,system,toggle,test:async()=>{await armAudio();chime();}};
}
export function AlarmSettings({alarm}){
 return <div className="detail-stack"><div className="setting-line"><span className="icon-tile bar"><BellRing/></span><div><strong>Сигнал в приложении</strong><small>На этом телефоне · {alarm.enabled?'включён':'выключен'}</small></div><button className={'switch'+(alarm.enabled?' on':'')} role="switch" aria-checked={alarm.enabled} aria-label="Сигнал в приложении" onClick={alarm.toggle}><i/></button></div>
   <p>В назначенное время открытое приложение подаст сигнал для ваших задач. Громкость зависит от настроек телефона.</p>{alarm.enabled&&<><p className="muted">Системные уведомления браузера {alarm.system?'разрешены':'выключены или недоступны'}.</p><button className="button secondary" onClick={alarm.test}><Volume2 size={16}/>Проверить звук</button></>}
   <div className="note"><Clock3 size={19}/><span>Для напоминания при закрытом приложении откройте нужную задачу, нажмите «Добавить в календарь телефона» и сохраните событие с оповещением.</span></div></div>;
}
