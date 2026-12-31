import {ViewedPhoto} from './viewed-photo.jsx';
import {taskRecipient} from '../shared.js';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import { BookOpen, Check, Image as Picture, X, ClipboardCheck, FileText, StickyNote, Pin, Inbox, LoaderCircle } from 'lucide-react';
import {Select} from './choice-field.jsx';
import {defaultRoles} from '../roles.js';
import { areas,kinds } from '../shared.js';
import { emojiGroups, topicEmoji } from '../topics.js';

export const kindIcon={recipe:BookOpen,checklist:ClipboardCheck,guide:FileText,note:StickyNote};
export function TopicIcon({topic,size='normal'}){
  return <span className={'icon-tile topic-emoji '+size} aria-hidden="true">{topicEmoji(topic)}</span>;
}
import {deferredResource} from './deferred-resource.js';
let emojiList;
function FullEmojiLibrary({onPick,selected}){
  const [library,setLibrary]=useState(null),[error,setError]=useState(false),[attempt,retry]=useState(0);
  const [query,setQuery]=useState(''),[category,setCategory]=useState('0'),[limit,setLimit]=useState(60);
  useEffect(()=>{
    let active=true;setError(false);
    (emojiList??=deferredResource(()=>import('./emoji-library.js'),null,'library')).mounted().then(({default:library})=>{if(active)setLibrary(library);},()=>{if(active)setError(true);});
    return ()=>{active=false;};
  },[attempt]);
  const normalized=query.trim().toLocaleLowerCase('ru').replace(/ё/g,'е');
  const matches=library?.filter(row=>normalized?row.search.includes(normalized):row.group===Number(category))||[];
  return <div className="full-emoji-library">
    <label>Поиск эмодзи<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setLimit(60);}}/></label>
    {!normalized&&<label>Раздел<Select value={category} onChange={e=>{setCategory(e.target.value);setLimit(60);}}>
      {['Смайлики и эмоции','Люди и жесты',null,'Животные и природа','Еда и напитки','Путешествия','Занятия','Предметы','Символы','Флаги'].map((name,i)=>name&&<option key={i} value={i}>{name}</option>)}
    </Select></label>}
    {!library&&(error?<button type="button" className="text-button" onClick={()=>retry(i=>i+1)}>Загрузить эмодзи ещё раз</button>:<p role="status">Загружаем эмодзи…</p>)}
    {library&&!matches.length&&<p role="status">Эмодзи не найдены.</p>}
    <div className="emoji-choices">{matches.slice(0,limit).map(({symbol,name})=><button type="button" key={symbol} title={name} aria-label={name}
      aria-pressed={selected===undefined?undefined:selected===symbol} onClick={()=>onPick(symbol)}><span aria-hidden="true">{symbol}</span></button>)}</div>
    {matches.length>limit&&<button type="button" className="text-button" onClick={()=>setLimit(n=>n+60)}>Показать ещё эмодзи</button>}
  </div>;
}
export function EmojiChoices({selected,onPick,label}){
  const [group,setGroup]=useState(()=>Object.keys(emojiGroups).find(key=>emojiGroups[key].some(([symbol])=>symbol===selected))||'feelings');
  return <div className="emoji-picker" data-swipe-scope role="group" aria-label={label}>
    <div className="emoji-groups" data-swipe-tabs role="group" aria-label="Категории эмодзи">
      {Object.entries({feelings:'Эмоции',gestures:'Жесты',shift:'Для смены',cafe:'Кофейня',all:'Все эмодзи'}).map(([id,title])=>
        <button key={id} type="button" aria-pressed={group===id} onClick={()=>setGroup(id)}>{title}</button>)}
    </div>
    {group==='all'?<FullEmojiLibrary onPick={onPick} selected={selected}/>:<div className="emoji-choices">
      {emojiGroups[group].map(([emoji,name])=><button key={emoji} type="button" title={name}
        aria-label={name} aria-pressed={selected===undefined?undefined:selected===emoji}
        onClick={()=>onPick(emoji)}><span aria-hidden="true">{emoji}</span></button>)}
    </div>}
  </div>;
}
export function Area({code,label}){return <span className={'area-tag '+code}>{label&&label+' · '}{areas[code]||code}</span>;}
export function Avatar({name,small=false,id,kind='profile',version=0,src='',className='',chat=false}){
  const source=src||(id&&Number(version)>0?'/api/avatar/'+kind+'?'+new URLSearchParams({id,v:String(version),...(chat&&{chat:'1'})}):'');
  const [failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[source]);
  const initials=(name||'С').trim().split(/\s+/).slice(0,2).map(x=>Array.from(x)[0]).join('').toUpperCase();
  return <span className={'avatar'+(small?' small':'')+(className?' '+className:'')} aria-hidden="true">{(!source||failed)&&initials}{source&&!failed&&<img src={source} alt="" decoding="async" draggable={false} onError={()=>setFailed(true)}/>}</span>;
}
export function IconButton({icon:Icon,label,className='',children,...rest}){return <button type="button" aria-label={label} title={label} className={'icon-button '+className} {...rest}><Icon size={19} aria-hidden="true"/>{children}</button>;}
export function Empty({icon:Icon=Inbox,title,children,action}){return <div className="empty"><span className="empty-icon"><Icon size={25}/></span><h3>{title}</h3>{children&&<p>{children}</p>}{action}</div>;}
export {Select};
export function SectionTitle({icon:Icon,title,action,actionText}){return <div className="section-title"><div>{Icon&&<Icon size={20} strokeWidth={1.8}/>}<h2>{title}</h2></div>{action&&<button className="text-button" onClick={action}>{actionText}</button>}</div>;}
export function RequiredMark(){return <span className="required-mark" aria-hidden="true">*</span>;}
export function Field({label,children,wide=false,requiredMark=false}){return <label className={'field'+(wide?' wide':'')}><span>{label}{requiredMark&&<RequiredMark/>}</span>{children}</label>;}
export function Dialog({title,onClose,children,wide=false,onPaste,className='',busy=false,surfaceRef}){
  const panel=useRef(),close=useRef(onClose);close.current=()=>{if(!busy)onClose();};
  useEffect(()=>{
    const focused=document.activeElement, previous=document.body.style.overflow;
    document.body.style.overflow='hidden';
    const p=panel.current;(p.querySelector('[data-initial-focus="true"]')||p).focus({preventScroll:true});
    const key=e=>{
      if(e.defaultPrevented||document.getElementById('root')?.hidden||document.querySelector('dialog[data-desk-picker][open]'))return;
      if(e.key==='Escape'){e.preventDefault();close.current();return;}
      if(e.key!=='Tab')return;
      const f=[...p.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]')].filter(x=>x.tabIndex>=0&&!x.matches(':disabled')&&x.getClientRects().length);
      if(!f.length){e.preventDefault();return;}
      if(e.shiftKey&&(document.activeElement===f[0]||document.activeElement===p)){e.preventDefault();f.at(-1).focus();}
      else if(!e.shiftKey&&document.activeElement===f.at(-1)){e.preventDefault();f[0].focus();}
    };
    document.addEventListener('keydown',key);
    return ()=>{document.removeEventListener('keydown',key);document.body.style.overflow=previous;if(focused?.isConnected)focused.focus({preventScroll:true});};
  },[]);
  return <div className="scrim" ref={surfaceRef} onMouseDown={e=>{if(e.target===e.currentTarget)close.current();}}><section className={'dialog '+className+(wide?' wide-dialog':'')} ref={panel} onPaste={onPaste} tabIndex={-1} aria-modal="true" role="dialog" aria-labelledby="dialog-title"><div className="dialog-head"><h2 id="dialog-title">{title}</h2><IconButton icon={X} label="Закрыть" disabled={busy} onClick={()=>close.current()}/></div>{children}</section></div>;
}
export function SaveButton({busy,disabled,children,busyLabel='Сохраняем…'}){return <button className="button primary" disabled={busy||disabled} aria-busy={Boolean(busy)}>{busy?<LoaderCircle className="spin" size={17} aria-hidden="true"/>:<Check size={17} aria-hidden="true"/>} {busy?<>{busyLabel} <span className="sr-only">{children}</span></>:children}</button>;}
export function Filters({value,setValue,items,label='Фильтр по разделу'}){return <div className="filters" data-swipe-tabs role="group" aria-label={label}>{items.map(([key,name])=><button key={key} aria-pressed={value===key} className={value===key?'selected':''} onClick={()=>setValue(key)}>{name}</button>)}</div>;}
const metaDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
export function MetaTime({at}){if(!at)return null;return <time dateTime={new Date(at).toISOString()}>{metaDate.format(at)}</time>;}
export function taskTarget(t,data){return taskRecipient(t,data.members,data.role_catalog||defaultRoles);}
export {api,revalidatePage,sessionHeaders,setClientWorkspace} from './api.js';
export function useSubmit(save,onSuccess,{confirmSave=false,onBusyChange}={}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[confirmed,setConfirmed]=useState(false);
  const lock=useRef(false),committed=useRef(null),active=useRef(true);
  useLayoutEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  useLayoutEffect(()=>{onBusyChange?.(busy);return()=>onBusyChange?.(false);},[busy,onBusyChange]);
  async function submit(event){event?.preventDefault();if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      let result;
      if(confirmSave&&committed.current)result=committed.current.result;
      else {result=await save();if(confirmSave&&!active.current)return;if(confirmSave){committed.current={result};setConfirmed(true);}}
      if(!confirmSave||active.current){await onSuccess(result);if(!confirmSave||active.current){committed.current=null;setConfirmed(false);}}
    }catch(e){if(!confirmSave||active.current)setError(confirmSave&&committed.current?'Сохранение подтверждено. '+e.message+' Нажмите «Обновить список».':e.message);}
    finally{lock.current=false;if(!confirmSave||active.current)setBusy(false);}}
  return {busy,error,submit,confirmed};
}
export function FormError({message}){return message?<p className="form-error" role="alert">{message}</p>:null;}
export function TopicRow({topic,onClick,active=false,compact=false,draft=''}){
  return <button className={'topic-row'+(active?' active':'')+(compact?' compact':'')} onClick={onClick}>
    <TopicIcon topic={topic}/><span className="row-copy"><strong>{topic.title}{!!topic.pinned&&<Pin size={12} aria-label="Закреплено"/>}</strong><small>{draft ? <><em className="draft-label">Черновик</em> · {draft}</> : topic.last_body||topic.description||areas[topic.area]}</small></span>{topic.unread>0&&<span className="unread" aria-label={'Непрочитанных сообщений '+topic.unread}>{topic.unread}</span>}</button>;
}
export function CardTile({card,onClick}){
  const I=kindIcon[card.kind]||BookOpen;
  const image=card.file_type?.startsWith('image/')||card.photo;
  return <button className="card-tile" onClick={onClick}>
    {image?<ViewedPhoto tile src={card.file_type?.startsWith('image/')?'/api/material-preview?id='+encodeURIComponent(card.id):card.photo} revision={card.version}><span className="tile-placeholder media-mist" aria-hidden="true"><Picture size={22}/></span></ViewedPhoto>:<span className={'tile-placeholder '+card.area}><I size={30}/></span>}
    <span className="tile-copy"><small><I size={13}/>{kinds[card.kind]}</small><strong>{card.title}</strong><span><Area code={card.area}/></span></span></button>;
}
export function MenuChoice({icon:I,title,sub,onClick}){return <button className="menu-choice" onClick={onClick}><span className="icon-tile all"><I size={21}/></span><span><strong>{title}</strong>{sub&&sub!==title&&<small>{sub}</small>}</span></button>;}
