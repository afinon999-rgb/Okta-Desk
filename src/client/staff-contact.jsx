import React,{useEffect,useId,useRef,useState} from 'react';
import {workplaceDescription} from '../internal-workplaces.js';
import {api,Avatar,FormError,useSubmit} from './ui.jsx';
export function StaffContact({id,topic,onClose}){
  const panel=useRef(null),close=useRef(onClose),titleId=useId();close.current=onClose;
  useEffect(()=>{
    const dialog=panel.current,focused=document.activeElement;dialog.showModal();
    const key=e=>{if(!dialog.open||!['Escape','Tab'].includes(e.key))return;e.stopImmediatePropagation();if(e.key==='Escape'){e.preventDefault();close.current();}};
    document.addEventListener('keydown',key,true);
    return()=>{document.removeEventListener('keydown',key,true);dialog.close();if(focused?.isConnected)focused.focus({preventScroll:true});};
  },[]);
  const [data,setData]=useState(null),[error,setError]=useState('');
  useEffect(()=>{let active=true;api('account/contact?'+new URLSearchParams({id,...topic&&{topic_id:topic}})).then(r=>{if(active)setData(r.person);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[id,topic]);
  return <dialog ref={panel} className="dialog staff-contact-dialog" aria-labelledby={titleId} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===e.currentTarget){const box=e.currentTarget.getBoundingClientRect();if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)onClose();}}}><div className="dialog-head"><h2 id={titleId}>{data?.name||'Профиль сотрудника'}</h2><button type="button" className="text-button" onClick={onClose}>Закрыть</button></div><FormError message={error}/>{data?<div className="detail-stack staff-contact-profile"><Avatar className="staff-contact-avatar" id={data.id} name={data.name} version={data.avatar_version} chat={Boolean(topic)}/><p>{workplaceDescription(data)}</p>{data.phone?<a className="button primary" href={'tel:'+data.phone}>Позвонить · {data.phone}</a>:<p>Телефон не указан.</p>}</div>:!error&&<p role="status">Открываем профиль…</p>}</dialog>;
}
export function StaffPhoneEditor(){
  const [phone,setPhone]=useState(''),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
  useEffect(()=>{let active=true;api('account/phone').then(r=>{if(active){setPhone(r.person.phone);setLoaded(true);}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[]);
  const form=useSubmit(()=>api('account/phone',{phone}),()=>setSaved(true));
  return <form className="detail-stack" onSubmit={form.submit}><label className="field"><span>Телефон для коллег</span><input type="tel" autoComplete="tel" maxLength={40} value={phone} disabled={!loaded||form.busy} onChange={e=>{setPhone(e.target.value);setSaved(false);}}/></label><small>Необязательно. Номер видят коллеги вашего формата и участники совместных чатов, включая другой формат.</small><FormError message={error||form.error}/><button className="button secondary" disabled={!loaded||form.busy}>{form.busy?'Сохраняем…':'Сохранить телефон'}</button>{saved&&<p role="status">Телефон сохранён.</p>}</form>;
}
