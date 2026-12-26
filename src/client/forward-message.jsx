import {roomCaption} from '../topics.js';
import React,{useEffect,useRef,useState} from 'react';
import {chatRegions} from '../collections.js';
import {newsDesk} from '../broadcast.js';
import {Dialog,FormError,Select,api} from './ui.jsx';

const destination=group=>roomCaption(group)+(group.regional?' · '+chatRegions[group.region]:'');
export function ForwardMessage({message,region,account,onClose,onSent}){
  const [targets,setTargets]=useState(null),[choice,setChoice]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(0),[busy,setBusy]=useState(false);
  const lock=useRef(false),pending=useRef(new Map());
  useEffect(()=>{
    let current=true;
    setTargets(null);setError('');setChoice('');
    api('chat/forward-targets?'+new URLSearchParams({source:message.seq,region}))
      .then(rows=>{if(current)setTargets(rows);}).catch(e=>{if(current)setError(e.message);});
    return ()=>{current=false;};
  },[message.seq,region,loading]);
  const target=choice===''?null:targets?.[Number(choice)];
  async function send(e){
    e.preventDefault();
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
  return <Dialog title="Переслать сообщение" onClose={()=>{if(!lock.current)onClose();}}>
    <form className="detail-stack" onSubmit={send}>
      {message.photoLabel&&<figure className="forward-photo"><img alt={message.photoLabel} src={'/api/chat-file?'+new URLSearchParams({message:message.seq,region,part:message.part,view:1})}/><figcaption>{message.photoLabel}</figcaption></figure>}
      {message.body&&<p className="message-quote">{message.body}</p>}
      {message.file_name&&<p>{message.file_name}</p>}
      {targets===null&&!error&&<p role="status">Загружаем группы…</p>}
      {targets?.length===0&&<p>Других групп, куда вы можете писать, пока нет.</p>}
      {targets?.length>0&&<label>В какую группу<Select aria-label="В какую группу" value={choice} disabled={busy} onChange={e=>{setChoice(e.target.value);setError('');}}>
        <option value="">Выберите группу</option>
        {targets.map((group,i)=><option key={group.id+'/'+group.region} value={i}>{destination(group)}</option>)}
      </Select></label>}
      {target&&<p><strong>{destination(target)}</strong><br/>{target.id===newsDesk?'Копия появится в объявлениях для сотрудников обоих регионов.':message.photoLabel?'Участники группы увидят только выбранное фото.':'Участники выбранной группы увидят копию сообщения и его вложений.'}</p>}
      <FormError message={error}/>
      <div className="button-row"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button>
        {targets===null&&error?<button type="button" className="button primary" onClick={()=>setLoading(n=>n+1)}>Повторить</button>
          :<button className="button primary" type="submit" disabled={!target||busy}>{busy?'Пересылаем…':'Переслать'}</button>}</div>
    </form>
  </Dialog>;
}
