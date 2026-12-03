import React,{useRef,useState} from 'react';
import {ClipboardMinus,Plus} from 'lucide-react';
import {branchLabel,inventoryUnits} from '../collections.js';
import {canParticipate} from '../roles.js';
import {titleDay} from '../shared.js';
import {api,Dialog,Empty,Field,FormError,Select} from './ui.jsx';
import {useCollectionListing} from './collections.jsx';

function WriteoffForm({locations,close,saved}){
  const [branch,setBranch]=useState(''),[item,setItem]=useState(''),[quantity,setQuantity]=useState(''),[unit,setUnit]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef(false),attempt=useRef();
  async function submit(event){
    event.preventDefault();
    if(pending.current)return;
    const fields={branch,item:item.trim(),quantity:quantity.trim(),unit};
    if(!fields.item||!branch||!unit||!/^\d{1,9}(?:[.,]\d{1,3})?$/.test(fields.quantity)||Number(fields.quantity.replace(',','.'))<=0){
      setError('Выберите точку и единицу, укажите продукт и положительный вес или количество.');return;
    }
    const key=JSON.stringify(fields);
    if(attempt.current?.key!==key)attempt.current={key,id:crypto.randomUUID()};
    pending.current=true;setBusy(true);setError('');
    try{await api('writeoffs',{...fields,id:attempt.current.id});saved(branch);}
    catch(e){setError(e.message);}
    finally{pending.current=false;setBusy(false);}
  }
  return <Dialog title="Новое списание" onClose={()=>{if(!pending.current)close();}}>
    <form className="form" onSubmit={submit}><fieldset disabled={busy} className="writeoff-fields">
      <Field label="Точка" requiredMark><Select aria-label="Точка" required value={branch} onChange={e=>setBranch(e.target.value)}>
        <option value="">Выберите точку</option>{locations.map(place=><option key={place.id} value={place.id}>{branchLabel(place.id,locations)}</option>)}
      </Select></Field>
      <Field label="Что списано" requiredMark><input required maxLength={160} value={item} onChange={e=>setItem(e.target.value)} placeholder="Например, молоко"/></Field>
      <div className="writeoff-measure"><Field label="Вес или количество" requiredMark><input required inputMode="decimal" maxLength={20} value={quantity} onChange={e=>setQuantity(e.target.value)} placeholder="0,5"/></Field>
      <Field label="Единица" requiredMark><Select aria-label="Единица" required value={unit} onChange={e=>setUnit(e.target.value)}><option value="">Выберите</option>
        {Object.entries(inventoryUnits).map(([id,label])=><option key={id} value={id}>{label}</option>)}</Select></Field></div>
    </fieldset><FormError message={error}/><button type="submit" className="button primary" disabled={busy}>{busy?'Сохраняем…':'Сохранить списание'}</button></form>
  </Dialog>;
}

export default function Writeoffs({viewer}){
  const locations=viewer.task_locations||viewer.locations||[];
  const [branch,setBranch]=useState(''),[form,setForm]=useState(false),[notice,setNotice]=useState('');
  const {current,error,moreBusy,more,reload}=useCollectionListing('writeoffs?'+new URLSearchParams({branch}),Boolean(branch));
  const open=()=>{setNotice('');setForm(true);};
  function saved(point){
    setForm(false);setBranch(point);if(point===branch)reload();setNotice('Списание сохранено');
  }
  return <>
    <div className="page-heading section-heading"><h1>Списания</h1>{canParticipate(viewer)&&<button className="button primary" onClick={open}><Plus size={17}/>Добавить списание</button>}</div>
    <section className="panel writeoff-journal" aria-label="Журнал списаний">
      <Field label="Точка журнала"><Select aria-label="Точка журнала" value={branch} onChange={event=>{setBranch(event.target.value);setNotice('');}}>
        <option value="">Выберите точку</option>{locations.map(place=><option key={place.id} value={place.id}>{branchLabel(place.id,locations)}</option>)}</Select></Field>
      {notice&&<p role="status">{notice}</p>}
      {error&&<div role="alert"><FormError message={error}/><button className="text-button" onClick={reload}>Повторить</button></div>}
      {branch&&!current&&!error&&<p role="status">Загружаем списания…</p>}
      {branch&&current?.entries.length===0&&<Empty icon={ClipboardMinus} title="На этой точке пока нет списаний"/>}
      {branch&&current?.entries.length>0&&<ul className="writeoff-list">{current.entries.map(entry=><li key={entry.id}>
        <div><strong>{entry.item}</strong><small>{titleDay(entry.day,{day:'numeric',month:'short',year:'numeric'})} · {entry.author_name}</small></div>
        <b>{entry.quantity.replace('.',',')} {inventoryUnits[entry.unit]}</b>
      </li>)}</ul>}
      {branch&&current?.cursor&&<button className="button secondary" onClick={more} disabled={moreBusy}>Показать ещё</button>}
    </section>
    {form&&<WriteoffForm locations={locations} close={()=>setForm(false)} saved={saved}/>}
  </>;
}
