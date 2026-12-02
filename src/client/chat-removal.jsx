import React,{useEffect,useRef,useState} from 'react';
import {api,Dialog,FormError} from './ui.jsx';

export function ChatRemoval({topic,region,through,onClose,onDone}){
  const personal=topic.kind==='direct';
  const [info,setInfo]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[revision,reload]=useState(0);
  const lock=useRef(false);
  useEffect(()=>{
    if(personal)return;
    let active=true;
    api('topic/removal?'+new URLSearchParams({id:topic.id,region}))
      .then(result=>{if(active)setInfo(result);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[topic.id,region,personal,revision]);
  async function submit(){
    if(lock.current||(!personal&&!info))return;
    lock.current=true;setBusy(true);setError('');
    try{
      if(personal)await api('direct/hide',{id:topic.id,through_seq:through});
      else await api('topic/remove?region='+region,{id:topic.id,confirm:topic.id,through_seq:info.through_seq});
      onDone();
    }catch(e){
      setError(e.message);
      if(!personal&&e.status===409){setInfo(null);reload(n=>n+1);}
    }finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title={personal?'Скрыть личный чат?':'Удалить тему для всех?'} onClose={()=>{if(!busy)onClose();}}>
    <div className="detail-stack">
      {personal?<p>Чат с «{topic.title}» исчезнет из вашего списка. У собеседника переписка сохранится. Новое сообщение или повторное открытие через список коллег вернёт чат со всей историей.</p>:
        info?<p>Тема «{info.title}» исчезнет у всех участников{info.region==='both'?' в обоих регионах':''}. Сообщений для удаления — {info.count}. Вложения также будут удалены. Отменить удаление в приложении нельзя.</p>:
        !error&&<p role="status">Проверяем историю темы…</p>}
      <FormError message={error}/>
      {!personal&&!info&&error&&<button type="button" className="text-button" onClick={()=>{setError('');reload(n=>n+1);}}>Обновить</button>}
      <div className="button-row"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button>
        <button type="button" className={'button '+(personal?'primary':'danger')} disabled={busy||(!personal&&!info)} onClick={submit}>{personal?'Скрыть у меня':'Удалить тему и историю'}</button>
      </div>
    </div>
  </Dialog>;
}
