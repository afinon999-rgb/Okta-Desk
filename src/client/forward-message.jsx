import {roomCaption} from '../topics.js';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {chatRegions} from '../collections.js';
import {chatMediaType} from '../chat-files.js';
import {newsDesk} from '../broadcast.js';
import {Dialog,FormError,TopicIcon,api} from './ui.jsx';
import {SearchBox} from './search-box.jsx';
import {Check,Circle} from 'lucide-react';
import {PhotoPreview} from './photo-viewer.jsx';

function context(group){
  if(group.regional)return chatRegions[group.region];
  if(group.kind==='group_topic')return 'Группа · '+group.parent_title;
  if(group.kind==='lead')return 'Руководство';
  return 'Группа';
}
const destination=group=>roomCaption(group)+' · '+context(group);
const normalize=text=>text.trim().toLocaleLowerCase('ru').replace(/ё/g,'е');
export function ForwardMessage({message,region,account,topics=[],rooms=[],onClose,onSent}){
  const [targets,setTargets]=useState(null),[target,setTarget]=useState(null),[query,setQuery]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(0),[busy,setBusy]=useState(false);
  const lock=useRef(false),pending=useRef(new Map());
  useEffect(()=>{
    const controller=new AbortController();
    setTargets(null);setError('');setTarget(null);setQuery('');
    api('chat/forward-targets?'+new URLSearchParams({source:message.seq,region}),undefined,controller.signal)
      .then(rows=>{if(!controller.signal.aborted)setTargets(rows);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[message.seq,region,loading]);
  // The confirmation may shorten the list, especially with a keyboard or a long group name.
  const list=useRef(null);
  useLayoutEffect(()=>{
    if(!target)return;
    const container=list.current,row=container.querySelector('[aria-pressed=true]');
    const reveal=()=>{
      const frame=container.getBoundingClientRect(),item=row.getBoundingClientRect();
      if(item.top<frame.top)container.scrollTop+=item.top-frame.top;
      else if(item.bottom>frame.bottom)container.scrollTop+=item.bottom-frame.bottom;
    };
    reveal();
    if(!window.ResizeObserver)return;
    const observer=new ResizeObserver(reveal);observer.observe(container);
    return ()=>observer.disconnect();
  },[target]);
  const words=normalize(query).split(/\s+/);
  // Annotate only destinations returned by the permission-checked endpoint.
  // Never reuse another city's activity timestamp for a regional room.
  const recent=new Map([...topics,...rooms].map(item=>[item.id,item.last_at||0]));
  const time=group=>group.regional&&group.region!==region?0:recent.get(group.id)||0;
  const matches=targets?.filter(group=>{
    const text=normalize(destination(group));
    return words.every(word=>text.includes(word));
  }).sort((a,b)=>time(b)-time(a));
  async function send(){
    if(lock.current||!target)return;
    lock.current=true;setBusy(true);setError('');
    const key='okta-forward/'+JSON.stringify([account,message.seq,message.part??null,target.id,target.region]);
    let token=pending.current.get(key);
    try{
      if(!token)try{token=sessionStorage.getItem(key);}catch{}
      if(!token)token=crypto.randomUUID();
      pending.current.set(key,token);
      try{sessionStorage.setItem(key,token);}catch{}
      const result=await api('chat/forward?region='+target.region,{token,topic_id:target.id,source:message.seq,part:message.part});
      try{sessionStorage.removeItem(key);}catch{}
      pending.current.delete(key);
      onSent(result,target.region);
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title="Переслать сообщение" className="forward-dialog" busy={busy} onClose={()=>{if(!lock.current)onClose();}}>
    {message.photoLabel?<figure className="forward-photo"><PhotoPreview name={message.photoLabel} mime={chatMediaType(message.file_name)} compact src={'/api/chat-file?'+new URLSearchParams({message:message.seq,region,part:message.part,view:1})}/><figcaption>{message.photoLabel}</figcaption></figure>:
      <p className="message-quote">{[message.body,message.file_name].filter(Boolean).join(' · ')||'Прикреплённый материал'}</p>}
    {targets===null&&!error&&<p role="status">Загружаем группы…</p>}
    {targets?.length===0&&<p>Других групп, куда вы можете писать, пока нет.</p>}
    {targets?.length>0&&<>
      <SearchBox value={query} placeholder="Найти группу или тему" onChange={value=>{
        if(lock.current)return;
        setQuery(value);setTarget(null);setError('');
      }}/>
      <div ref={list} className="forward-targets" role="group" aria-label="Группы и темы">
        {!query.trim()&&matches.length>0&&time(matches[0])>0&&<small className="forward-sort">Сначала недавние</small>}
        {matches.map(group=><button type="button" key={group.id+'/'+group.region} aria-pressed={group===target} disabled={busy}
          aria-label={destination(group)} onClick={()=>{setTarget(group===target?null:group);setError('');}}>
          <TopicIcon topic={group} size="small"/>
          <span><strong>{roomCaption(group)}</strong><small>{context(group)}</small></span>
          {group===target?<span className="forward-check"><Check size={16} aria-hidden="true"/></span>:<Circle className="forward-tick" size={20} aria-hidden="true"/>}
        </button>)}
        {!matches.length&&<p role="status">Группы и темы не найдены.</p>}
      </div>
    </>}
    {target&&<div className={'forward-confirm'+(target.id===newsDesk||message.photoLabel?' is-warning':'')} aria-live="polite">
      <strong>{destination(target)}</strong>
      <p>{target.id===newsDesk?'Копия появится в объявлениях для сотрудников обоих регионов.':message.photoLabel?'Участники группы увидят только выбранное фото.':'Участники выбранной группы увидят копию сообщения и его вложений.'}</p>
    </div>}
    <FormError message={error}/>
    <div className="button-row"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button>
      {targets===null&&error?<button type="button" className="button primary" onClick={()=>setLoading(n=>n+1)}>Повторить</button>
        :<button className="button primary" type="button" onClick={send} disabled={!target||busy}>{busy?'Пересылаем…':'Переслать'}</button>}</div>
  </Dialog>;
}
