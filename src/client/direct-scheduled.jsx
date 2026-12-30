import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Clock,Trash2} from 'lucide-react';
import {cafeDay,cafeTime,dayDelta,taskUnix,validDay} from '../shared.js';
import {api,Dialog,Field,FormError} from './ui.jsx';
import {DateInput} from './date-input.jsx';
import {clearCancelledToken,editDraft,finishSend,prepareSend} from './drafts.js';
import {pollWhileVisible} from './refresh.js';

const formatted=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'});
export default function ScheduledDirect({topic,draftKey,text,attached,writable,onClose,onDelivered}){
  const [start]=useState(()=>Date.now()+30*60000),[date,setDate]=useState(()=>cafeDay(start)),[time,setTime]=useState(()=>cafeTime(start));
  const [items,setItems]=useState(null),[readError,setReadError]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState('');
  const alive=useRef(false),revision=useRef(0),lock=useRef(false),request=useRef(null);
  const load=useCallback(async()=>{
    const key=++revision.current;
    request.current?.abort();
    request.current=new AbortController();
    try{
      const result=await api('direct/scheduled?'+new URLSearchParams({topic:topic.id}),undefined,request.current.signal);
      if(alive.current&&key===revision.current){setItems(result.items);setReadError('');}
    }catch(e){if(alive.current&&key===revision.current){setReadError(e.message);if([401,403,404].includes(e.status))setItems(null);}}
    finally{if(key===revision.current)request.current=null;}
  },[topic.id]);
  useEffect(()=>{
    const cancel=()=>{revision.current++;request.current?.abort();request.current=null;};
    alive.current=true;
    const stop=pollWhileVisible(15000,()=>{if(!request.current)void load();},cancel);
    return ()=>{alive.current=false;cancel();stop();};
  },[load]);
  async function schedule(event){
    event.preventDefault();if(lock.current||!writable||attached||!text.trim())return;
    setNotice('');setError('');
    const due=validDay(date)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time)?taskUnix(date,time):NaN;
    if(!Number.isFinite(due)||due<=Date.now()||due>Date.now()+365*86400000){setError('Выберите время в будущем в пределах года.');return;}
    const outgoing=prepareSend(draftKey);
    if(outgoing.material||outgoing.fileHint||!outgoing.text.trim())return;
    lock.current=true;setBusy('new');
    try{
      const result=await api('direct/scheduled',{id:outgoing.token,topic_id:topic.id,body:outgoing.text.trim(),due_at:due});
      finishSend(draftKey,outgoing.token);if(!alive.current)return;
      setNotice(result.sent?'Сообщение уже отправлено.':'Запланировано на '+formatted.format(due)+' МСК.');
      if(result.sent)onDelivered();void load();
    }catch(e){
      if(e.status===409&&e.code==='schedule_cancelled')clearCancelledToken(draftKey,outgoing.token);
      if(alive.current){setError(e.message);void load();}
    }finally{lock.current=false;if(alive.current)setBusy('');}
  }
  async function cancel(id){
    if(lock.current)return;lock.current=true;setBusy(id);setError('');setNotice('');
    try{await api('direct/scheduled/cancel',{id,topic_id:topic.id});
      clearCancelledToken(draftKey,id);if(!alive.current)return;
      setItems(current=>current?.filter(item=>item.id!==id));setNotice('Отправка отменена.');}
    catch(e){if(alive.current)setError(e.message);}finally{if(alive.current)void load();lock.current=false;if(alive.current)setBusy('');}
  }
  return <Dialog title="Отложенные сообщения" onClose={()=>{if(!lock.current)onClose();}}><div className="dm-tools">
    <p className="dm-to">Кому · {topic.title}</p>
    {writable&&!attached?<form className="dm-schedule-form" onSubmit={schedule}>
      <Field label="Текст сообщения"><textarea name="scheduled_body" rows={3} required maxLength={4000} value={text} disabled={Boolean(busy)} onChange={e=>editDraft(draftKey,{text:e.target.value})}/></Field>
      <div className="dm-when"><DateInput label="Дата отправки" name="scheduled_day" value={date} onChange={setDate} required min={cafeDay()} max={dayDelta(cafeDay(),365)} disabled={Boolean(busy)}/>
        <Field label="Время, МСК"><input type="time" name="scheduled_time" required value={time} disabled={Boolean(busy)} onChange={e=>setTime(e.target.value)}/></Field></div>
      <button className="button primary" disabled={Boolean(busy)||!text.trim()}><Clock size={17}/>{busy==='new'?'Сохраняем…':'Запланировать'}</button>
    </form>:<p>{attached?'Чтобы отложить отправку текста, уберите вложение из черновика.':'Отправка сообщений в этом чате сейчас недоступна.'}</p>}
    <FormError message={error}/>{notice&&<p role="status" className="dm-notice">{notice}</p>}
    <section className="dm-outbox" aria-label="Ваши отложенные сообщения"><h3>Ожидают отправки</h3>
      {readError&&<><FormError message={readError}/><button className="text-button" type="button" onClick={load}>Повторить</button></>}
      {items===null?!readError&&<p role="status">Загружаем…</p>:!items.length?<p>Нет отложенных сообщений</p>:<ul>{items.map(item=><li key={item.id}><div>
        <time dateTime={new Date(item.due_at).toISOString()}>{formatted.format(item.due_at)} МСК</time><p>{item.body}</p></div>
        <button className="icon-button" aria-label={'Отменить отправку · '+formatted.format(item.due_at)} title="Отменить отправку" type="button" disabled={Boolean(busy)} onClick={()=>cancel(item.id)}><Trash2 size={17}/></button></li>)}</ul>}
    </section>
  </div></Dialog>;
}
