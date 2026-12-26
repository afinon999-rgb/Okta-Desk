import {roomCaption} from '../topics.js';
import './chat.css';
import React,{useEffect,useRef,useState} from 'react';
import {Search,Info} from 'lucide-react';
import {api,Dialog,FormError,MetaTime} from './ui.jsx';
import {SearchBox} from './search-box.jsx';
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
export function ChatSearch({spec,open,close,onSelect,onReset}){
  const [query,setQuery]=useState(spec.query||''),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const request=useRef(null),committed=useRef(''),form=useRef(null),selected=useRef(null),scroll=useRef(0);
  async function load(before=null){
    const term=before?committed.current:query.trim();if(term.length<2){setResult(null);setError('Введите хотя бы два символа.');return;}
    request.current?.abort();const controller=new AbortController();request.current=controller;setBusy(true);setError('');
    if(!before){committed.current=term;setResult(null);}
    try{
      const params=new URLSearchParams({q:term,view:spec.view,region:spec.region,...spec.topic&&{topic:spec.topic},...before&&{before}});
      const page=await api('chat/search?'+params,null,controller.signal);
      if(!controller.signal.aborted){
        setResult(old=>before?{topics:old?.topics||[],items:[...(old?.items||[]),...page.items],next:page.next}:page);
        const input=form.current?.querySelector('input');if(document.activeElement===input&&input.value===term)input.blur();
      }
    }catch(e){if(!controller.signal.aborted)setError(e.message);}finally{if(!controller.signal.aborted)setBusy(false);}
  }
  useEffect(()=>{if(spec.query?.trim().length>=2)load();return ()=>request.current?.abort();},[]);
  useEffect(()=>{if(!open||!selected.current)return;const frame=requestAnimationFrame(()=>{
    const panel=form.current?.closest('[role=dialog]'),card=[...panel?.querySelectorAll('[data-search-result]')||[]].find(node=>node.dataset.searchResult===selected.current);
    if(panel)panel.scrollTop=scroll.current;if(card){card.focus({preventScroll:true});card.scrollIntoView({block:'nearest'});}
  });return ()=>cancelAnimationFrame(frame);},[open]);
  if(!open)return null;
  function select(item,event){selected.current=item.topic_id+'/'+(item.seq||0);scroll.current=event.currentTarget.closest('[role=dialog]')?.scrollTop||0;onSelect(item);goto('topics',item.topic_id,'',spec.region,item.seq||0);}
  return <Dialog className="chat-search-dialog" title={spec.topic?'Поиск в теме':'Поиск по истории чатов'} onClose={close}><div className="detail-stack chat-history-search">
    <form ref={form} className="chat-search-row" onSubmit={event=>{event.preventDefault();load();}}><SearchBox icon={false} value={query} placeholder={spec.view==='direct'?'Имя или сообщение':'Тема или сообщение'} initialFocus={!selected.current} maxLength={100} onSubmit={()=>load()} onChange={value=>{request.current?.abort();setBusy(false);setQuery(value);setResult(null);setError('');selected.current=null;onReset?.();}}/>
      <button type="submit" className="icon-button" aria-label="Найти по истории" disabled={busy}><Search size={20}/></button></form>
    <p className="muted">{spec.topic?'В выбранной теме':{topic:'Общие чаты',lead:'Чат руководства',direct:'Личные чаты'}[spec.view]}{spec.view==='topic'?' · '+chatRegions[spec.region]:''}. Только доступные вам сообщения.</p>
    <FormError message={error}/>{result&&<>
      {result.topics.length>0&&<><h3>Темы</h3>{result.topics.map(item=><button type="button" className="chat-search-result" key={item.topic_id} data-search-result={item.topic_id+'/0'} onClick={event=>select(item,event)}><strong>{roomCaption(item)}</strong></button>)}</>}
      {result.items.length>0&&<><h3>Сообщения</h3>{result.items.map(item=><button type="button" className="chat-search-result" key={item.topic_id+'/'+item.seq} data-search-result={item.topic_id+'/'+item.seq} onClick={event=>select(item,event)}><strong>{roomCaption(item)}</strong><small>{item.author} · <MetaTime at={item.created_at}/></small><span>{item.fragment}</span></button>)}</>}
      {!result.items.length&&!result.topics.length&&<p>{result.next?'В этой части истории совпадений нет. Продолжите поиск в предыдущих сообщениях.':'Совпадений нет.'}</p>}
      {result.next&&<button type="button" className="button secondary" disabled={busy} onClick={()=>load(result.next)}>Продолжить поиск</button>}
    </>}{busy&&<p role="status">Ищем в истории…</p>}
  </div></Dialog>;
}
