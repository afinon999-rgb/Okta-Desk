import React,{useEffect,useState} from 'react';
import {ExternalLink,MapPin,Warehouse} from 'lucide-react';
import {isDeskAndroid} from './android-notice-setup.jsx';
import {api,Dialog,Field,FormError,SaveButton,useSubmit} from './ui.jsx';

function EditLink({item,close,saved}){
  const [url,setUrl]=useState(item.url);
  const {busy,error,submit}=useSubmit(()=>api('warehouses',{id:item.id,version:item.version,url}),saved);
  return <Dialog title={item.name} onClose={()=>{if(!busy)close();}}>
    <form className="form" onSubmit={submit}>
      <Field label="Ссылка на Google Таблицу"><input type="url" maxLength={1500} value={url} onChange={e=>setUrl(e.target.value)}/></Field>
      <FormError message={error}/><SaveButton busy={busy}>Сохранить ссылку</SaveButton>
    </form>
  </Dialog>;
}

export default function Warehouses(){
  const [editable,setEditable]=useState(false),[items,setItems]=useState(null),[error,setError]=useState(''),[edit,setEdit]=useState(null),[refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError('');
    api('warehouses',undefined,controller.signal).then(result=>{if(!controller.signal.aborted){setItems(result.items);setEditable(result.editable);}}).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
    return ()=>controller.abort();
  },[refresh]);
  function saved(changed){
    setItems(rows=>rows.map(item=>item.id===changed.id?{...item,...changed}:item));
    setEdit(null);
  }
  return <section aria-label="Склады">
    {error&&<><FormError message={error}/><button className="text-button" onClick={()=>setRefresh(n=>n+1)}>Повторить</button></>}
    {!items&&!error&&<p role="status">Загружаем склады…</p>}
    {items&&<div className="warehouse-grid">{items.map(item=><article className="panel warehouse-card" key={item.id}><Warehouse size={24} aria-hidden="true"/>
      <h3>{item.name}</h3><span className="warehouse-city"><MapPin size={14} aria-hidden="true"/>{item.city}</span>
      <div className="button-row">
        {item.url?<a className="button secondary" href={item.url} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer"><ExternalLink size={16}/>Открыть таблицу</a>:<span className="muted">Таблица не привязана</span>}
        {editable&&<button type="button" className="text-button" onClick={()=>setEdit(item)}>{item.url?'Изменить ссылку':'Привязать таблицу'}</button>}
      </div>
    </article>)}</div>}
    {edit&&<EditLink item={edit} close={()=>setEdit(null)} saved={saved}/>}
  </section>;
}
