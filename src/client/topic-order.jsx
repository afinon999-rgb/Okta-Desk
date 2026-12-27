import {roomCaption} from '../topics.js';
import React,{useRef,useState} from 'react';
import {ArrowUp,ArrowDown} from 'lucide-react';
import {Dialog,FormError,IconButton,TopicIcon,api} from './ui.jsx';
import {chatRegions} from '../collections.js';

function initialOrder(data,kind){
  const list=kind==='topic'?data.topics:data.rooms.filter(room=>room.kind==='lead');
  return {list,version:data.topic_order_versions?.[kind]??0};
}
export function TopicOrderDialog({data,kind,refresh,onClose}){
  const [snapshot,setSnapshot]=useState(()=>initialOrder(data,kind));
  const [list,setList]=useState(snapshot.list),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [conflict,setConflict]=useState(false),[announcement,setAnnouncement]=useState('');
  const lock=useRef(false);
  const changed=list.some((t,i)=>snapshot.list[i]?.id!==t.id);
  function move(index,step){
    const next=[...list];
    [next[index+step],next[index]]=[next[index],next[index+step]];
    setList(next);
    setAnnouncement(roomCaption(list[index])+' · место '+(index+step+1)+' из '+list.length);
  }
  async function save(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      await api('topic/order?region='+data.region,{kind,version:snapshot.version,ids:list.map(t=>t.id)});
      await refresh();onClose();
    }catch(e){setConflict(e.status===409);setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  async function reload(){
    if(lock.current)return;
    lock.current=true;setBusy(true);
    try{
      const current=await refresh();
      if(!current?.viewer.is_owner){setError('Не удалось обновить список. Попробуйте ещё раз.');return;}
      const next=initialOrder(current,kind);
      setSnapshot(next);setList(next.list);setConflict(false);setError('');setAnnouncement('Актуальный порядок загружен.');
    }finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title="Порядок тем" onClose={()=>{if(!lock.current)onClose();}}>
    <p className="topic-order-scope">{kind==='lead'?'Чат руководства':'Общие чаты · '+chatRegions[data.region]}</p>
    <ol className="topic-order-list">{list.map((topic,index)=><li key={topic.id}>
      <TopicIcon topic={topic}/><span>{roomCaption(topic)}</span>
      <IconButton icon={ArrowUp} label={'Поднять «'+roomCaption(topic)+'»'} disabled={busy||conflict||index===0} onClick={()=>move(index,-1)}/>
      <IconButton icon={ArrowDown} label={'Опустить «'+roomCaption(topic)+'»'} disabled={busy||conflict||index===list.length-1} onClick={()=>move(index,1)}/>
    </li>)}</ol>
    <span role="status" className="sr-only">{announcement}</span>
    <FormError message={error}/>
    <div className="topic-order-footer">
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button>
      {conflict?<button type="button" className="button primary" disabled={busy} onClick={reload}>Загрузить порядок</button>:
        <button type="button" className="button primary" disabled={busy||!changed} onClick={save}>{busy?'Сохраняем…':'Сохранить'}</button>}
    </div>
  </Dialog>;
}
