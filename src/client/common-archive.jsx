import React,{useEffect,useRef,useState} from 'react';
import {commonChatId} from '../topics.js';
import {boundedJson} from './api.js';
import {Dialog,FormError} from './ui.jsx';

const path='topic/common-archive';
const date=new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeZone:'Europe/Moscow'});

export function CommonArchive({close,done}){
  const [info,setInfo]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[attempt,review]=useState(0);
  const lock=useRef(false),active=useRef(null);
  useEffect(()=>{
    const request=new AbortController();active.current=request;
    boundedJson(path,undefined,30000,request.signal).then(result=>{
      if(!request.signal.aborted)setInfo(result);
    }).catch(e=>{if(!request.signal.aborted)setError(e.message);});
    return ()=>request.abort();
  },[attempt]);
  async function remove(){
    if(lock.current||!info?.revision||info.removed)return;
    const {signal}=active.current;
    lock.current=true;setBusy(true);
    try{
      const result=await boundedJson(path,{confirm:commonChatId,revision:info.revision},90000,signal);
      if(!signal.aborted)setInfo(result);
    }catch(e){
      if(!signal.aborted){setInfo(null);setError(e.message);}
    }finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  const exit=()=>{if(!lock.current)(info?.removed?done:close)();};
  return <Dialog title={info?.removed?'Архив удалён':'Удалить архив для всех?'} onClose={exit} busy={busy}>
    <div className="detail-stack">
      {info?.removed?<p role="status">{info.pending?'Тема и сообщения удалены. Очистка файлов продолжится автоматически. Осталось файлов — '+info.pending+'.':'Общий чат двух форматов и его история удалены.'}</p>:
        info?<><p>«Общий чат двух форматов» исчезнет у всех сотрудников Окта-Брю и Окта-Фест. Будут удалены переписка КМВ и Домодедово, старая общая история и вложения.</p>
          <div className="facts">
            <div><span>Сообщения</span><strong>{info.messages}</strong></div>
            <div><span>Файлы</span><strong>{info.files}</strong></div>
            {info.last!=null&&<div><span>Последнее сообщение</span><strong>{date.format(info.last)}</strong></div>}
          </div>
          <p>Восстановить архив в приложении нельзя.</p></>:
          !error&&<p role="status">Проверяем историю и вложения…</p>}
      <FormError message={error}/>
      {error&&<button type="button" className="text-button" onClick={()=>{setError('');review(n=>n+1);}}>Проверить состояние</button>}
      <div className="button-row">
        <button type="button" className="button secondary" onClick={exit} disabled={busy}>{info?.removed?'К списку чатов':'Отмена'}</button>
        {info&&!info.removed&&<button type="button" className="button danger" onClick={remove} disabled={busy}>{busy?'Удаляем…':'Удалить архив навсегда'}</button>}
      </div>
    </div>
  </Dialog>;
}
