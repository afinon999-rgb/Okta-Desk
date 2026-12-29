import React,{useState,useRef,useEffect,useCallback} from 'react';
import { Inbox,Mail,Plus,KeyRound,Copy,Send,ChevronLeft,LockKeyhole } from 'lucide-react';
import { api,Dialog,Empty,Field,FormError,MetaTime } from './ui.jsx';

import {refreshRequests} from './refresh.js';
import {stored,remember,markReplySeen} from './letter-access.jsx';

const uuidPattern='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
function parseCode(value){
  const m=new RegExp('^('+uuidPattern+')\\.([a-f0-9]{64})$','i').exec(value.trim());
  if(!m)throw new Error('Вставьте полный код переписки.');
  return {id:m[1].toLowerCase(),key:m[2].toLowerCase()};
}
const newReceipt=()=>({id:crypto.randomUUID(),key:Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')});

function Recovery({refValue}){
  const [copied,setCopied]=useState(false),field=useRef(null);
  const code=refValue.id+'.'+refValue.key;
  return <details className="receipt-code"><summary><KeyRound size={16}/>Код переписки для другого телефона</summary>
    <p>Сохраните код для другого телефона. По нему можно читать письма и отвечать от вашего имени.</p>
    <input aria-label="Код переписки" readOnly value={code} ref={field} onFocus={e=>e.target.select()}/>
    <button className="text-button" onClick={async()=>{try{await navigator.clipboard.writeText(code);setCopied(true);}catch{field.current.focus();field.current.select();}}}><Copy size={15}/>{copied?'Скопировано':'Скопировать код'}</button></details>;
}
function Writer({restore,account,back,open,guard}){
  const [subject,setSubject]=useState(''),[body,setBody]=useState(''),[code,setCode]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [refValue]=useState(newReceipt),[token]=useState(()=>crypto.randomUUID()),lock=useRef(false);
  async function submit(e){
    e.preventDefault();if(lock.current)return;lock.current=true;guard.current=true;setBusy(true);setError('');
    try{
      const ref=restore?parseCode(code):refValue;
      if(restore)await api('letters/read',ref);
      else{await remember(account,ref);await api('letters/create',{...ref,token,subject,body});}
      const persisted=await remember(account,ref);
      open(ref,!persisted);
    }catch(e){setError(e.message);}finally{lock.current=false;guard.current=false;setBusy(false);}
  }
  return <form className="form" onSubmit={submit}>
    {restore?<Field label="Код переписки"><textarea required rows={3} value={code} onChange={e=>setCode(e.target.value)} autoCapitalize="none" spellCheck={false}/></Field>:<>
      <p className="letter-privacy"><LockKeyhole size={17}/>Владелец увидит тему, текст и время отправки. Имя, роль и точка к письму не прикрепляются.</p>
      <Field label="Тема"><input required maxLength={110} value={subject} onChange={e=>setSubject(e.target.value)} placeholder="О чём вы хотите сообщить?"/></Field>
      <Field label="Сообщение"><textarea required maxLength={6000} rows={5} value={body} onChange={e=>setBody(e.target.value)} placeholder="Опишите, что произошло"/></Field></>}
    <FormError message={error}/><button className="button primary" disabled={busy}>{restore?<KeyRound size={17}/>:<Send size={17}/>} {busy?'Сохраняем…':restore?'Открыть переписку':'Отправить владельцу'}</button>
    <button type="button" className="text-button mail-history" disabled={busy} onClick={back}><Inbox size={16}/>Мои письма</button>
  </form>;
}
function Conversation({entry,account,inbox,back,volatile,onRead}){
  const [thread,setThread]=useState(null),[older,setOlder]=useState([]),[noMore,setNoMore]=useState(false),[loadingOld,setLoadingOld]=useState(false);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[text,setText]=useState('');
  const attempt=useRef(null),sending=useRef(false),lastSeen=useRef(0);
  const [reads]=useState(refreshRequests);
  const load=useCallback((join=true)=>reads.run(async(current,signal)=>{
    try{
      const r=await api('letters/read',{...entry,inbox},signal);
      if(!current())return;
      const newest=r.messages.at(-1)?.seq;
      if(inbox&&newest>lastSeen.current){lastSeen.current=newest;onRead();}
      setThread(previous=>{
        if(!previous||r.messages.length&&previous.messages.at(-1)?.seq<r.messages[0].seq)return r;
        return {...r,messages:[...new Map([...previous.messages,...r.messages].map(m=>[m.seq,m])).values()]};
      });
      setError('');
    }catch(e){if(current())setError(e.message);}
  },join),[entry,inbox,onRead,reads]);
  useEffect(()=>{
    load();const timer=setInterval(()=>{if(!document.hidden)load();},12000);
    return()=>{clearInterval(timer);reads.invalidate();};
  },[load,reads]);
  const lastOwner=thread?.messages.reduce((seq,m)=>m.side==='owner'?m.seq:seq,0);
  useEffect(()=>{
    if(inbox||!lastOwner)return;
    function mark(){if(!document.hidden)markReplySeen(account,entry,lastOwner);}
    mark();document.addEventListener('visibilitychange',mark);
    return ()=>document.removeEventListener('visibilitychange',mark);
  },[account,entry,inbox,lastOwner]);
  async function send(e){
    e.preventDefault();const body=text.trim();if(sending.current||!body)return;sending.current=true;setBusy(true);setError('');
    if(attempt.current?.body!==body)attempt.current={token:crypto.randomUUID(),body};
    try{await api('letters/reply',{...entry,inbox,...attempt.current});setText(draft=>draft.trim()===body?'':draft);attempt.current=null;await load(false);}
    catch(e){setError(e.message);}finally{sending.current=false;setBusy(false);}
  }
  const messages=[...new Map([...older,...thread?.messages||[]].map(m=>[m.seq,m])).values()].sort((a,b)=>a.seq-b.seq);
  return <><button className="archive-back" onClick={back}><ChevronLeft size={16}/>{inbox?'Входящие':'Мои письма'}</button>
    {thread&&<div className="panel private-letter"><div className="letter-title"><Mail size={21}/><h2>{thread.letter.subject}</h2></div>
      {!inbox&&<><Recovery refValue={entry}/>{volatile&&<p className="form-error">Браузер не сохраняет код. Скопируйте его, чтобы вернуться к переписке.</p>}</>}
      {thread.more&&!noMore&&<button className="text-button" disabled={loadingOld} onClick={async()=>{setLoadingOld(true);try{const r=await api('letters/read',{...entry,inbox,before:messages[0].seq});setOlder(o=>[...r.messages,...o]);setNoMore(!r.more);}catch(e){setError(e.message);}finally{setLoadingOld(false);}}}>Предыдущие сообщения</button>}
      <div className="letter-messages">{messages.map(m=><article key={m.seq} className={'letter-message '+m.side}><header><strong>{m.side==='owner'?'Владелец':inbox?'Сотрудник':'Вы'}</strong><MetaTime at={m.created_at}/></header><p>{m.body}</p></article>)}</div>
      <form className="form" onSubmit={send}><Field label={inbox?'Ответ сотруднику':'Дополнить письмо'}><textarea required rows={2} maxLength={6000} value={text} onChange={e=>setText(e.target.value)}/></Field>
      <button className="button primary" disabled={busy||!text.trim()}><Send size={16}/>{busy?'Отправляем…':'Отправить ответ'}</button></form></div>}
    {!thread&&!error&&<p role="status">Открываем переписку…</p>}<FormError message={error}/>{error&&!thread&&<button className="text-button" onClick={load}>Повторить</button>}</>;
}
export function Letters({viewer,onClose,onRead,personal,compose=false}){
  const inbox=viewer.is_owner&&!compose,account=viewer.id;
  const [ownerItems,setItems]=useState(null),[selected,setSelected]=useState(null),[modal,setModal]=useState(()=>inbox||stored(account).length?'':'write'),[volatile,setVolatile]=useState(false);
  const [error,setError]=useState(''),[rev,setRev]=useState(0),[cursor,setCursor]=useState(null),[moreBusy,setMoreBusy]=useState(false);
  const items=inbox?ownerItems:personal.items,loadError=inbox?error:personal.error;
  const refreshPersonal=personal.refresh;
  useEffect(()=>{if(!inbox&&!selected&&!modal)refreshPersonal();},[inbox,selected,modal,refreshPersonal]);
  const guard=useRef(false),beforePage=useRef(false);
  useEffect(()=>{
    if(!inbox||selected||modal)return;beforePage.current=false;let active=true,version=0,request;
    async function refresh(){
      const seq=++version;
      try{
        request?.abort();request=new AbortController();
        const result=await api('letters/inbox',undefined,request.signal);
        if(active&&seq===version){setItems(result.items);setCursor(result.cursor||null);setError('');}
      }catch(e){if(active&&seq===version)setError(e.message);}
      finally{if(seq===version)request=null;}
    }
    refresh();const wake=()=>{if(!document.hidden)refresh();};window.addEventListener('focus',wake);
    const timer=setInterval(()=>{if(!document.hidden&&!beforePage.current&&!request)refresh();},15000);
    return()=>{active=false;request?.abort();clearInterval(timer);window.removeEventListener('focus',wake);};
  },[inbox,account,selected,rev,modal]);
  const open=(r,v=false)=>{setSelected(r);setVolatile(v);setModal('');};
  const title=inbox?'Входящие владельца':selected?'Переписка с владельцем':modal==='write'?'Анонимное письмо':modal==='restore'?'Открыть по коду':'Мои письма';
  return <Dialog title={title} onClose={()=>{if(!guard.current)onClose();}}>
    {selected?<Conversation account={account} entry={selected} inbox={inbox} volatile={volatile} onRead={onRead} back={()=>setSelected(null)}/>:
    modal?<Writer key={modal} account={account} restore={modal==='restore'} guard={guard} back={()=>setModal('')} open={open}/>:
    <div className="letter-center">
    {!inbox&&<div className="letter-actions"><button className="button primary" onClick={()=>setModal('write')}><Plus size={17}/>Написать письмо</button><button className="button secondary" onClick={()=>setModal('restore')}><KeyRound size={16}/>Открыть по коду</button></div>}
    <FormError message={loadError}/>{loadError&&<button className="text-button" onClick={()=>inbox?setRev(r=>r+1):refreshPersonal()}>Повторить</button>}
    {items?.length?<div className="panel letter-list">{items.map(l=><button key={l.id} onClick={()=>open(inbox?{id:l.id}:stored(account).find(k=>k.id===l.id))}><Mail size={19}/><span><strong>{l.subject}{!!l.unread&&<em className="unread-letter">Новое</em>}</strong><small>{l.last_side==='owner'?'Ответ владельца':inbox?'Ожидает ответа':'Отправлено владельцу'} · <MetaTime at={l.updated_at}/></small></span></button>)}</div>:
      (items?<div className="panel"><Empty icon={Inbox} title={inbox?'Входящих писем пока нет':'Писем пока нет'}/></div>:!loadError&&<p role="status">Открываем письма…</p>)}
    {cursor&&<button className="button secondary" disabled={moreBusy} onClick={async()=>{beforePage.current=true;setMoreBusy(true);try{const r=await api('letters/inbox?before='+cursor);setItems(old=>[...new Map([...old,...r.items].map(x=>[x.id,x])).values()]);setCursor(r.cursor);}catch(e){setError(e.message);}finally{setMoreBusy(false);}}}>Показать ещё</button>}
    </div>}</Dialog>;
}
