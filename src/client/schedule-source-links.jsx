import React,{useEffect,useRef,useState} from 'react';
import {ExternalLink,MoreHorizontal} from 'lucide-react';
import {apiWithTimeout} from './api.js';
import {Dialog,IconButton} from './ui.jsx';
import {isDeskAndroid} from './android-notice-setup.jsx';
import {checkedScheduleUrl,scheduleAccessUrl,scheduleAccountChooser} from './schedule-source-url.js';
export default function ScheduleSourceLinks({branch,owner,allowed,staffUrl,account,revision}){
  const scope=account+'/'+branch+'/'+revision+'/'+Boolean(owner&&allowed);
  const regional=owner&&allowed&&branch==='yam';
  const [result,setResult]=useState(null),[error,setError]=useState(''),[retry,setRetry]=useState(0),[opened,setOpened]=useState(false);
  const transition=useRef({scope:null,id:0});
  if(transition.current.scope!==scope){transition.current={scope,id:transition.current.id+1};}
  const requestKey=scope+'/'+transition.current.id+'/'+retry;
  useEffect(()=>{
    setResult(null);setOpened(false);setError('');if(!regional)return;
    let active=true;const request=apiWithTimeout('schedule/source');
    request.result.then(value=>{if(active)setResult({requestKey,url:checkedScheduleUrl(value.url)});}).catch(()=>{if(active){setResult(null);setError('Не удалось получить источник этой точки.');}});
    return ()=>{active=false;request.abort();};
  },[requestKey,regional]);
  const url=allowed?(regional?(result?.requestKey===requestKey?result.url:''):checkedScheduleUrl(staffUrl)):'';
  return <>{url&&<><a className="schedule-source" href={url} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer"><ExternalLink size={16}/>Открыть в Google Таблицах</a>
    <IconButton label="Другие способы открыть таблицу" onClick={()=>setOpened(true)}><MoreHorizontal size={20}/></IconButton>
    {opened&&<Access key={requestKey+'/'+url} mainBook={owner&&branch!=='yam'} url={url} close={()=>setOpened(false)}/>}</>}
    {regional&&!error&&!url&&<p role="status">{result?.requestKey===requestKey?'Источник этой точки не подключён.':'Получаем источник этой точки…'}</p>}
    {regional&&error&&<p role="status">{error} <button type="button" className="text-button" onClick={()=>setRetry(n=>n+1)}>Повторить</button></p>}</>;
}
function Access({url,close,mainBook}){
  const [status,setStatus]=useState(''),[manual,setManual]=useState(false),field=useRef(null),active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  useEffect(()=>{if(manual){field.current?.focus();field.current?.select();}},[manual]);
  const safe=scheduleAccessUrl(url);
  async function copy(){try{await navigator.clipboard.writeText(safe);if(active.current){setStatus('Ссылка скопирована');setManual(false);}}catch{if(active.current){setStatus('Скопируйте выделенную ссылку вручную');setManual(true);}}}
  return <Dialog title="Доступ к таблице" onClose={close}><div className="schedule-access detail-stack">
    {mainBook&&<p>Это основная книга графика для владельца.</p>}
    <p>Выберите аккаунт, которому открыт доступ. Если Google снова просит разрешение, запросите его у владельца таблицы</p>
    <a className="button secondary" href={scheduleAccountChooser(url)} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer">Выбрать аккаунт Google</a>
    <button type="button" className="button secondary" onClick={copy}>Скопировать ссылку</button>
    <p role="status">{status}</p>{manual&&<textarea ref={field} aria-label="Ссылка на таблицу для ручного копирования" readOnly value={safe} onFocus={event=>event.target.select()}/>}
  </div></Dialog>;
}
