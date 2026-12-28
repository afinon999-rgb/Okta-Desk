import {readWorkplaces,ordinaryReadTimeout} from './api.js';
import {MapPin} from 'lucide-react';
import React,{useEffect,useRef,useState} from 'react';
import {Field,FormError,RequiredMark,Select,api} from './ui.jsx';
import {workplaceDescription} from '../internal-workplaces.js';

export function workplaceValues(form){
  const raw=form.getAll('workplaces');
  return {workplace:String(form.get('workplace')||'').trim(),workplaces:raw.map(id=>id.trim()).filter(Boolean)};
}

export function WorkplaceField({format,initial='',initialPlaces,disabled=false,required=true,colleague=false}){
  const [directory,setDirectory]=useState(null),[attempt,setAttempt]=useState(0);
  const [choices,setChoices]=useState({});
  useEffect(()=>{
    if(!format)return;
    const deadline=Date.now()+ordinaryReadTimeout;
    let request=new AbortController();
    const detach=()=>window.removeEventListener('online',reconnect);
    async function load(signal){
      try{
        const {workplaces,internalWorkplaces=[]}=await readWorkplaces(format,signal,deadline-Date.now());
        if(!Array.isArray(workplaces)||!Array.isArray(internalWorkplaces))throw new Error();
        if(signal.aborted)return;
        detach();setDirectory({format,workplaces,internalWorkplaces});
      }catch(error){
        if(signal.aborted)return;
        if(error.status&&error.status<500)detach();
        setDirectory({format,error:true});
      }
    }
    function reconnect(){
      if(document.hidden)return;
      detach();
      if(Date.now()>=deadline)return;
      request.abort();request=new AbortController();
      setDirectory(null);load(request.signal);
    }
    window.addEventListener('online',reconnect);load(request.signal);
    return ()=>{detach();request.abort();};
  },[format,attempt]);
  const locations=directory?.format===format?directory.workplaces:null;
  const failed=Boolean(format&&directory?.format===format&&directory.error);
  const departments=directory?.format===format?directory.internalWorkplaces:null;
  const firstFormat=useRef(format);
  const entries=[...(locations||[]),...(departments||[])];
  const initialSelection=format===firstFormat.current?(initialPlaces||(initial?[{id:initial,name:initial}]:[])):[];
  const nextCustom=useRef(0);
  const choice=choices[format]||{selected:initialSelection.map(p=>({key:p.id,id:p.id})),primary:initialSelection[0]?.id};
  const list=choice.selected;
  const primary=list.find(p=>p.key===choice.primary)||list[0];
  const change=(selected,key=choice.primary)=>setChoices(old=>({...old,[format]:{selected,primary:key}}));
  const toggle=id=>change(list.some(p=>p.id===id)?list.filter(p=>p.id!==id):[...list,{id,key:id}]);
  const custom=list.filter(p=>!entries.some(e=>e.id===p.key));
  const title=id=>entries.find(p=>p.id===id)?.name||id;
  function retry(){setDirectory(null);setAttempt(value=>value+1);}
  return <fieldset className="workplace-field" disabled={disabled}>
    <legend>Места работы{required&&<><RequiredMark/><span className="sr-only"> · выберите хотя бы одно</span></>}</legend>
    {!format?<small>Сначала выберите формат заведения.</small>:failed?<><FormError message="Не удалось загрузить места работы."/><button type="button" className="text-button" onClick={retry}>Повторить загрузку</button></>:!locations?<small role="status">Загружаем список…</small>:<>
      <small className="muted">Отметьте все точки и подразделения, {colleague?'где работает сотрудник.':'где вы работаете.'}</small>
      <div className="workplace-checks">{entries.map(p=><label key={p.id}>
        <input type="checkbox" checked={list.some(item=>item.key===p.id)} onChange={()=>toggle(p.id)}/>
        <span>{p.name}</span></label>)}</div>
      {custom.map((row,i)=><div className="workplace-custom" key={row.key}>
        <Field label={'Название или адрес точки '+(i+1)} requiredMark><input required minLength={2} maxLength={120} value={row.id}
          onChange={e=>change(list.map(p=>p.key===row.key?{...p,id:e.target.value}:p))}/></Field>
        <button type="button" className="text-button" aria-label={'Убрать точку '+(row.id||i+1)} onClick={()=>change(list.filter(p=>p.key!==row.key))}>Убрать</button></div>)}
      {!locations.length&&list.length<32&&<button type="button" className="text-button" onClick={()=>change([...list,{key:'draft/'+ ++nextCustom.current,id:''}])}>Добавить адрес точки</button>}
      {list.length>1&&<Field label="Основное место работы" requiredMark={required}><Select required={required} value={primary.key} onChange={e=>change(list,e.target.value)}>
        {list.map(p=><option key={p.key} value={p.key}>{title(p.id)||'Новая точка'}</option>)}</Select></Field>}
      {list.map(p=><input type="hidden" key={p.key} name="workplaces" value={p.id}/>)}
      <input type="hidden" name="workplace" value={primary?.id||''}/>
      {required&&!list.length&&<small className="muted">Выберите хотя бы одно место работы.</small>}
    </>}
  </fieldset>;
}

export function WorkplaceSetting({viewer,refresh}){
  const [editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  async function submit(e){
    e.preventDefault();
    const places=workplaceValues(new FormData(e.currentTarget));
    if(!places.workplace){setError('Укажите основное место работы.');return;}
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await api('account/workplace',places);await refresh();setEditing(false);}
    catch(e){setError(e.message);}
    finally{setBusy(false);lock.current=false;}
  }
  return editing?<form className="form" onSubmit={submit}>
    <WorkplaceField format={viewer.home_format} initial={viewer.workplace} initialPlaces={viewer.workplaces} disabled={busy}/>
    <FormError message={error}/><div className="button-row"><button type="submit" className="button primary" disabled={busy}>{busy?'Сохраняем…':'Сохранить'}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>setEditing(false)}>Отмена</button></div></form>:
    <div className="workplace-summary"><span className="icon-tile all"><MapPin size={21} aria-hidden="true"/></span><span className="workplace-copy"><strong>Места работы</strong><small>{viewer.workplace_name?workplaceDescription(viewer):'Не указано'}</small>
      <button type="button" className="text-button" aria-label="Изменить места работы" onClick={()=>{setError('');setEditing(true);}}>{viewer.workplace_name?'Изменить':'Указать'}</button></span></div>;
}
