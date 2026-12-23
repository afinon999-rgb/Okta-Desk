import React,{useMemo,useState} from 'react';
import {Check} from 'lucide-react';
import {areas,kinds} from '../shared.js';
import {canEditMaterials} from '../roles.js';
import {api,Field,FormError,Select} from './ui.jsx';

const normalize=text=>text.toLocaleLowerCase('ru-RU').replaceAll('ё','е').trim();
export default function MaterialSelectionEditor({viewer,cards,team,onConflict,onSaved}){
  const slots=cards.filter(card=>((viewer.is_owner||!viewer.role?.startsWith('custom:'))&&canEditMaterials(viewer,card.area)));
  const [slot,setSlot]=useState(slots[0]?.slot);
  const current=slots.find(card=>card.slot===slot)||slots[0];
  const [query,setQuery]=useState(''),[choice,choose]=useState(''),[limit,setLimit]=useState(20);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const visible=useMemo(()=>{
    const items=team.filter(card=>!card.sample&&['guide','checklist'].includes(card.kind));
    const needle=normalize(query);
    return items.filter(card=>((viewer.is_owner||!viewer.role?.startsWith('custom:'))&&canEditMaterials(viewer,card.area))&&!card.archived&&
      (!needle||normalize(card.title+' '+(card.category||'')).includes(needle)))
      .sort((a,b)=>a.title.localeCompare(b.title,'ru'));
  },[team,viewer,query]);
  function clearChoice(){choose('');setQuery('');setLimit(20);setError('');}
  async function save(event){
    event.preventDefault();if(!current||!choice||busy)return;
    setBusy(true);setError('');
    try{onSaved(await api('home-materials',{slot:current.slot,version:current.version,source:'team',id:choice}));}
    catch(e){setError(e.message);if(e.status===409){choose('');await onConflict();}}
    finally{setBusy(false);}
  }
  if(!current)return null;
  const selected=visible.find(card=>card.id===choice);
  return <form onSubmit={save} className="home-material-form">
    <Field label="Место на главной"><Select value={current.slot} disabled={busy} onChange={e=>{
      const card=slots.find(item=>item.slot===Number(e.target.value));setSlot(card.slot);
      clearChoice();
    }}>{slots.map(card=><option key={card.slot} value={card.slot}>{card.slot}. {card.title}</option>)}</Select></Field>
    <Field label="Найти материал"><input type="search" value={query} onChange={e=>{setQuery(e.target.value);choose('');setLimit(20);}}/></Field>
      <div className="home-material-options" aria-label="Доступные материалы">
        {visible.slice(0,limit).map(card=>{
          const onHome=cards.some(item=>item.id===card.id&&item.source==='team');
          return <button type="button" disabled={busy||onHome} key={card.id} aria-pressed={choice===card.id}
            onClick={()=>{choose(card.id);setError('');}}><span>{card.title}<small>{[areas[card.area],kinds[card.kind],onHome?'На главной':''].filter(Boolean).join(' · ')}</small></span>{choice===card.id&&<Check size={17}/>}</button>;
        })}
        {!visible.length&&<p className="muted">Подходящих материалов нет.</p>}
        {visible.length>limit&&<button type="button" className="text-button" onClick={()=>setLimit(n=>n+20)}>Показать ещё</button>}
      </div>
    <FormError message={error}/>
    <button type="submit" disabled={busy||!selected} className="button primary">{busy?'Сохраняем…':'Сохранить'}</button>
  </form>;
}
