import './chat.css';
import React,{useEffect,useRef,useState} from 'react';
import {Search,Info} from 'lucide-react';
import {api,Dialog,FormError,MetaTime} from './ui.jsx';
import {goto} from './navigation.js';
import {chatRegions} from '../collections.js';

export function MessageInfo({topic,message,region,history,close}){
  const [data,setData]=useState(null),[error,setError]=useState(''),[revision,reload]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();setData(null);setError('');
    api('chat/message-info?'+new URLSearchParams({topic:topic.id,seq:message.seq,region,...history&&{history}}),null,controller.signal)
      .then(result=>{if(!controller.signal.aborted)setData(result);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[topic.id,message.seq,region,history,revision]);
  return <Dialog title="Сведения о сообщении" onClose={close}><div className="detail-stack message-info">
    {!data&&!error&&<p role="status">Проверяем сведения…</p>}<FormError message={error}/>{error&&<button type="button" className="button secondary" onClick={()=>reload(n=>n+1)}>Повторить</button>}
    {data&&<><h3>Реакции</h3>{data.reactions.length?<ul>{data.reactions.map(row=><li key={row.id+'/'+row.emoji}><span>{row.emoji}</span> {row.name}</li>)}</ul>:<p className="muted">Реакций пока нет.</p>}
      <h3>Прочитали</h3><p className="muted">Отметка охватывает это сообщение по последней прочитанной позиции в чате{data.region in chatRegions?' · '+chatRegions[data.region]:''}. Точное время чтения не сохраняется.</p>
      {data.readers.length?<ul>{data.readers.map(row=><li key={row.id}>{row.name}</li>)}</ul>:<p className="muted">Подтверждённых отметок чтения пока нет.</p>}</>}
  </div></Dialog>;
}
export function ChatSearch({spec,open,close,onSelect}){
  const [query,setQuery]=useState(spec.query||''),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const request=useRef(null),committed=useRef('');
  async function load(before=null){
    const term=before?committed.current:query.trim();if(term.length<2){setError('Введите хотя бы два символа.');return;}
    request.current?.abort();const controller=new AbortController();request.current=controller;setBusy(true);setError('');
    if(!before){committed.current=term;setResult(null);}
    try{
      const params=new URLSearchParams({q:term,view:spec.view,region:spec.region,...spec.topic&&{topic:spec.topic},...before&&{before}});
      const page=await api('chat/search?'+params,null,controller.signal);
      if(!controller.signal.aborted)setResult(old=>before?{topics:old?.topics||[],items:[...(old?.items||[]),...page.items],next:page.next}:page);
    }catch(e){if(!controller.signal.aborted)setError(e.message);}finally{if(!controller.signal.aborted)setBusy(false);}
  }
  useEffect(()=>{if(spec.query?.trim().length>=2)load();return ()=>request.current?.abort();},[]);
  if(!open)return null;
  function select(item){onSelect();goto('topics',item.topic_id,'',spec.region,item.seq||0);}
  return <Dialog title={spec.topic?'Поиск в теме':'Поиск по истории чатов'} onClose={close}><div className="detail-stack chat-history-search">
    <form className="chat-search-row" onSubmit={event=>{event.preventDefault();load();}}><input type="search" aria-label="Тема или сообщение" placeholder="Тема или сообщение" value={query} maxLength={100} onChange={event=>setQuery(event.target.value)} data-initial-focus="true"/>
      <button type="submit" className="icon-button" aria-label="Найти по истории" disabled={busy}><Search size={20}/></button></form>
    <p className="muted">{spec.topic?'В выбранной теме':{topic:'Общие чаты',lead:'Чат руководства',direct:'Личные чаты'}[spec.view]}{spec.view==='topic'?' · '+chatRegions[spec.region]:''}. Только доступные вам сообщения.</p>
    <FormError message={error}/>{result&&<>
      {result.topics.length>0&&<><h3>Темы</h3>{result.topics.map(item=><button type="button" className="chat-search-result" key={item.topic_id} onClick={()=>select(item)}><strong>{item.title}</strong></button>)}</>}
      {result.items.length>0&&<><h3>Сообщения</h3>{result.items.map(item=><button type="button" className="chat-search-result" key={item.topic_id+'/'+item.seq} onClick={()=>select(item)}><strong>{item.title}</strong><small>{item.author} · <MetaTime at={item.created_at}/></small><span>{item.fragment}</span></button>)}</>}
      {!result.items.length&&!result.topics.length&&<p>{result.next?'В этой части истории совпадений нет. Продолжите поиск в предыдущих сообщениях.':'Совпадений нет.'}</p>}
      {result.next&&<button type="button" className="button secondary" disabled={busy} onClick={()=>load(result.next)}>Продолжить поиск</button>}
    </>}{busy&&<p role="status">Ищем в истории…</p>}
  </div></Dialog>;
}
