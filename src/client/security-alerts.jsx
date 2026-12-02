import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import {api,MetaTime} from './ui.jsx';
import {formats} from '../collections.js';

const message={
  roles:'Попытка изменить роли или права',accounts:'Попытка изменить доступ к аккаунту',
  assistants:'Попытка изменить доступ помощника',topics:'Попытка изменить настройки тем',
  moderation:'Попытка изменить ограничения чата',news:'Попытка изменить публикацию новостей',
  venues:'Попытка изменить данные точки',schedule:'Попытка изменить график смен',
  materials:'Попытка изменить материалы',achievements:'Попытка изменить достижения',
  tasks:'Попытка изменить задачи',files:'Попытка изменить файлы без разрешения',
  alerts:'Попытка изменить статус уведомлений',bot_write:'Команда за пределами прав помощника',
  bot_command:'Вызов недоступной команды помощника',file_signature:'Загрузка заблокирована по сигнатуре угрозы'
};
export function SecurityAlerts({unread,refresh}){
  const [items,setItems]=useState([]),[cursor,setCursor]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [open,setOpen]=useState(unread>0),request=useRef(0);
  const load=useCallback(async before=>{
    const ticket=++request.current;
    setBusy(true);setError('');
    try{
      const result=await api('security/alerts'+(before?'?before='+before:''));
      if(ticket!==request.current)return;
      setItems(old=>before?[...old,...result.items]:result.items);
      setCursor(result.cursor);
    }catch(e){if(ticket===request.current)setError(e.message);}
    finally{if(ticket===request.current)setBusy(false);}
  },[]);
  useEffect(()=>{
    if(open)load();
    return ()=>{request.current++;};
  },[load,open,unread]);
  async function mark(id){
    setBusy(true);setError('');
    try{
      await api('security/read',{ids:[id]});
      setItems(old=>old.map(item=>item.id===id?{...item,unread:0}:item));
      await refresh();
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <section className="mention-inbox security-inbox">
    <button type="button" className="security-heading" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <ShieldCheck size={18} aria-hidden="true"/><strong>Безопасность</strong>
      {unread>0&&<span>Новые · {unread}</span>}
    </button>
    {open&&<>
      {error&&<p role="alert">{error} <button className="text-button" onClick={()=>load()}>Повторить</button></p>}
      {!error&&!items.length&&<p className="muted" role="status">{busy?'Загружаем уведомления…':'За последние 30 дней предупреждений нет.'}</p>}
      {items.map(item=><article key={item.id} className="security-event">
        <strong>{message[item.kind]}</strong>
        <div><span>{item.actor_kind==='bot'?'Помощник':'Сотрудник'} · {item.actor_name||'Аккаунт удалён'} · {formats[item.workspace]}</span></div>
        <small><MetaTime at={item.last_at}/>{item.attempts>1?' · Попыток за час — '+item.attempts:''}</small>
        {item.unread>0&&<button type="button" className="text-button" disabled={busy} onClick={()=>mark(item.id)}>Отметить прочитанным</button>}
      </article>)}
      {cursor&&<button className="text-button" disabled={busy} onClick={()=>load(cursor)}>Показать ещё</button>}
    </>}
  </section>;
}
