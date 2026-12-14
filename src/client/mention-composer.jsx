import React,{useRef,useState} from 'react';
import {roleName} from '../roles.js';
import {mentionQuery,moveSpans} from './mention-text.js';

export function MentionBody({message}){
  let spans;
  try{spans=JSON.parse(message.mentions||'[]');}catch{return message.body;}
  const parts=[];let offset=0;
  for(const {start,label} of spans){
    parts.push(message.body.slice(offset,start),<mark key={start} className="chat-mention">@{label}</mark>);
    offset=start+label.length+1;
  }
  return [...parts,message.body.slice(offset)];
}

export function useMentionComposer({text,spans,people,viewer,input,edit,shared=false}){
  const [caret,setCaret]=useState(null),[index,setIndex]=useState(0),[dismissed,setDismissed]=useState(null);
  const list=useRef(null);
  const query=mentionQuery(text,caret,spans);
  const signature=query&&[query.start,query.end,query.query].join('/');
  const visible=!!query&&signature!==dismissed;
  const candidates=visible?people.filter(p=>p.id!==viewer&&p.role!=='assistant'&&(shared||p.home_format==='brew'||p.dual_access||p.is_owner)&&p.name.toLocaleLowerCase('ru').includes(query.query.toLocaleLowerCase('ru'))):[];
  const active=candidates.length?Math.min(index,candidates.length-1):0;
  function locate(el){
    const {selectionStart:start,selectionEnd:end}=el;
    setCaret(start===end?start:null);
  }
  function place(next){
    setCaret(next);
    input.current?.focus({preventScroll:true});
    requestAnimationFrame(()=>input.current?.setSelectionRange(next,next));
  }
  function insertAt(){
    const el=input.current;if(!el)return;
    const start=el.selectionStart,end=el.selectionEnd;
    const symbol=start&&!/[\s([{«"'—,;:!?]/.test(text[start-1])?' @':'@';
    const next=text.slice(0,start)+symbol+text.slice(end);
    if(next.length>4000)return;
    edit({text:next,mentions:moveSpans(text,next,spans,start+symbol.length)});setIndex(0);setDismissed(null);place(start+symbol.length);
  }
  function choose(person){
    if(!query||!person)return;
    const token='@'+person.name;
    const following=text.slice(query.end);
    const insert=token+(/^\s/u.test(following)?'':' ');
    const next=text.slice(0,query.start)+insert+following;
    if(next.length>4000)return;
    const retained=moveSpans(text,next,spans,query.start+insert.length).filter(s=>s.start<query.start||s.start>=query.start+insert.length);
    edit({text:next,mentions:[...retained,{start:query.start,id:person.id,label:person.name}].sort((a,b)=>a.start-b.start)});
    setIndex(0);place(query.start+token.length+1);
  }
  function onKeyDown(e){
    if(!visible||e.nativeEvent.isComposing)return false;
    if(e.key==='Escape'){e.preventDefault();setDismissed(signature);return true;}
    if(candidates.length&&['ArrowDown','ArrowUp'].includes(e.key)){
      e.preventDefault();const next=(active+(e.key==='ArrowDown'?1:-1)+candidates.length)%candidates.length;setIndex(next);
      list.current?.children[next]?.scrollIntoView?.({block:'nearest'});return true;
    }
    if(candidates.length&&e.key==='Enter'&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){
      e.preventDefault();choose(candidates[active]);return true;
    }
    return false;
  }
  return {
    props:{onSelect:e=>locate(e.currentTarget),onClick:e=>locate(e.currentTarget),onChange:e=>{edit({text:e.target.value,mentions:moveSpans(text,e.target.value,spans,e.target.selectionEnd)});locate(e.target);setIndex(0);setDismissed(null);},
      'aria-autocomplete':'list','aria-controls':visible?'chat-mention-list':undefined,'aria-activedescendant':visible&&candidates.length?'mention-choice-'+active:undefined},
    onKeyDown,
    insertAt,dismiss:()=>setDismissed(signature),
    menu:visible&&<div className="mention-picker"><div className="mention-menu-title">Кому адресовано сообщение</div>
      <div id="chat-mention-list" ref={list} role="listbox" aria-label="Сотрудники для упоминания">
        {candidates.map((p,i)=><button type="button" role="option" id={'mention-choice-'+i} aria-selected={active===i} key={p.id} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(p)}>
          <strong>{p.name}</strong><small>{roleName(p)}</small></button>)}
      </div>{!candidates.length&&<p>{query.query?'Сотрудников с таким именем нет.':'Здесь появятся коллеги, которые вошли в Окта-Брю.'}</p>}</div>
  };
}
