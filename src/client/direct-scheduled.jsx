import React,{useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Clock,Trash2} from 'lucide-react';
import {cafeDay,cafeTime,dayDelta,taskUnix,validDay} from '../shared.js';
import {chatRegions} from '../collections.js';
import {roomCaption} from '../topics.js';
import {api,Field,FormError} from './ui.jsx';
import {DateInput} from './date-input.jsx';
import {clearCancelledToken,editDraft,finishSend,prepareSend} from './drafts.js';
import {pollWhileVisible} from './refresh.js';

const formatted=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'});

function blocked(draft,reply){
  if(draft.material||draft.fileHint||draft.file||draft.photoPending)return 'Чтобы отложить отправку текста, уберите вложение из черновика.';
  if(reply||draft.replyRef)return 'Ответ нельзя отправить позже. Чтобы запланировать текст, отмените ответ в чате.';
  if(draft.mentions.length)return 'Чтобы запланировать текст, уберите упоминания сотрудников из черновика.';
  return '';
}

export default function ScheduledMessages({topic,region,draftKey,otherKey,draft,reply,writable,onBusyChange,onDelivered}){
  const {text}=draft;
  const [composing,setComposing]=useState(()=>Boolean(text.trim()));
  const reason=writable?blocked(draft,reply):'Здесь можно посмотреть и отменить свои отложенные сообщения.';
  const personal=topic.kind==='direct';
  const scope=personal?'':'?'+new URLSearchParams({region});
  const listPath='direct/scheduled?'+new URLSearchParams({topic:topic.id,...!personal&&{region}});
  const destination=[topic.parent_title,roomCaption(topic),topic.kind==='topic'&&chatRegions[region]].filter(Boolean).join(' · ');
  const [start]=useState(()=>Date.now()+30*60000),[date,setDate]=useState(()=>cafeDay(start)),[time,setTime]=useState(()=>cafeTime(start));
  const [items,setItems]=useState(null),[readError,setReadError]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState('');
  const alive=useRef(false),revision=useRef(0),lock=useRef(false),request=useRef(null);
  useLayoutEffect(()=>{onBusyChange(Boolean(busy));return ()=>onBusyChange(false);},[busy,onBusyChange]);
  const load=useCallback(async()=>{
    const key=++revision.current;
    request.current?.abort();
    request.current=new AbortController();
    try{
      const result=await api(listPath,undefined,request.current.signal);
      if(alive.current&&key===revision.current){setItems(result.items);setReadError('');}
    }catch(e){if(alive.current&&key===revision.current){setReadError(e.message);if([401,403,404].includes(e.status))setItems(null);}}
    finally{if(key===revision.current)request.current=null;}
  },[listPath]);
  useEffect(()=>{
    const cancel=()=>{revision.current++;request.current?.abort();request.current=null;};
    alive.current=true;
    const stop=pollWhileVisible(15000,()=>{if(!request.current)void load();},cancel);
    return ()=>{alive.current=false;cancel();stop();};
  },[load]);
  async function schedule(event){
    event.preventDefault();if(lock.current||reason||!composing||!text.trim())return;
    setNotice('');setError('');
    const due=validDay(date)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time)?taskUnix(date,time):NaN;
    if(!Number.isFinite(due)||due<=Date.now()||due>Date.now()+365*86400000){setError('Выберите время в будущем в пределах года.');return;}
    let outgoing;
    lock.current=true;setBusy('new');
    try{
      outgoing=prepareSend(draftKey);
      if(blocked(outgoing,reply)||outgoing.text!==text){setError('Черновик изменился. Проверьте сообщение.');return;}
      const result=await api('direct/scheduled'+scope,{id:outgoing.token,topic_id:topic.id,body:outgoing.text.trim(),due_at:due});
      finishSend(draftKey,outgoing.token,otherKey);if(!alive.current)return;
      setComposing(false);
      setNotice(result.sent?'Сообщение уже отправлено.':'Запланировано на '+formatted.format(due)+' МСК.');
      if(result.sent)onDelivered();void load();
    }catch(e){
      if(outgoing&&e.status===409&&e.code==='schedule_cancelled')clearCancelledToken(draftKey,outgoing.token);
      if(alive.current){setError(outgoing?e.message:'Не удалось подготовить сообщение. Попробуйте ещё раз.');void load();}
    }finally{lock.current=false;if(alive.current)setBusy('');}
  }
  async function cancel(id){
    if(lock.current)return;lock.current=true;setBusy(id);setError('');setNotice('');
    try{await api('direct/scheduled/cancel'+scope,{id,topic_id:topic.id});
      clearCancelledToken(draftKey,id);if(!alive.current)return;
      setItems(current=>current?.filter(item=>item.id!==id));setNotice('Отправка отменена.');}
    catch(e){if(alive.current)setError(e.message);}finally{if(alive.current)void load();lock.current=false;if(alive.current)setBusy('');}
  }
  return <div className="dm-tools" data-update-sensitive>
    <p className="dm-to">{personal?'Кому':'Чат'} · {destination}</p>
    {reason?<p>{reason}</p>:composing?<form className="dm-schedule-form" onSubmit={schedule}>
      <Field label="Текст сообщения"><textarea name="scheduled_body" rows={3} required maxLength={4000} value={text} disabled={Boolean(busy)} onChange={e=>editDraft(draftKey,{text:e.target.value})}/></Field>
      <div className="dm-when"><DateInput label="Дата отправки" name="scheduled_day" value={date} onChange={setDate} required min={cafeDay()} max={dayDelta(cafeDay(),365)} disabled={Boolean(busy)}/>
        <Field label="Время, МСК"><input type="time" name="scheduled_time" required value={time} disabled={Boolean(busy)} onChange={e=>setTime(e.target.value)}/></Field></div>
      <button className="button primary" disabled={Boolean(busy)||!text.trim()}><Clock size={17}/>{busy==='new'?'Сохраняем…':'Запланировать'}</button>
    </form>:!notice&&<p>Напишите текст в чате и удерживайте кнопку отправки или нажмите на часы.</p>}
    <FormError message={error}/>{notice&&<p role="status" className="dm-notice">{notice}</p>}
    <section className="dm-outbox" aria-label="Ваши отложенные сообщения"><h3>Ожидают отправки</h3>
      {readError&&<><FormError message={readError}/><button className="text-button" type="button" onClick={load}>Повторить</button></>}
      {items===null?!readError&&<p role="status">Загружаем…</p>:!items.length?<p>Нет отложенных сообщений</p>:<ul>{items.map(item=><li key={item.id}><div>
        <time dateTime={new Date(item.due_at).toISOString()}>{formatted.format(item.due_at)} МСК</time><p>{item.body}</p></div>
        <button className="icon-button" aria-label={'Отменить отправку · '+formatted.format(item.due_at)+' МСК · '+item.body.slice(0,60)} title="Отменить отправку" type="button" disabled={Boolean(busy)} onClick={()=>cancel(item.id)}><Trash2 size={17}/></button></li>)}</ul>}
    </section>
  </div>;
}
