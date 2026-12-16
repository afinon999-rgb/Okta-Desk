import React,{useEffect,useState} from 'react';
import {api,Dialog,FormError,useSubmit} from './ui.jsx';
export function StaffContact({id,topic,onClose}){
  const [data,setData]=useState(null),[error,setError]=useState('');
  useEffect(()=>{let active=true;api('account/contact?'+new URLSearchParams({id,...topic&&{topic_id:topic}})).then(r=>{if(active)setData(r.person);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[id,topic]);
  return <Dialog title={data?.name||'Профиль сотрудника'} onClose={onClose}><FormError message={error}/>{data?<div className="detail-stack">{data.phone?<a className="button primary" href={'tel:'+data.phone}>Позвонить · {data.phone}</a>:<p>Телефон не указан.</p>}</div>:!error&&<p role="status">Открываем профиль…</p>}</Dialog>;
}
export function StaffPhoneEditor(){
  const [phone,setPhone]=useState(''),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
  useEffect(()=>{let active=true;api('account/phone').then(r=>{if(active){setPhone(r.person.phone);setLoaded(true);}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[]);
  const form=useSubmit(()=>api('account/phone',{phone}),()=>setSaved(true));
  return <form className="detail-stack" onSubmit={form.submit}><label className="field"><span>Телефон для коллег</span><input type="tel" autoComplete="tel" maxLength={40} value={phone} disabled={!loaded||form.busy} onChange={e=>{setPhone(e.target.value);setSaved(false);}}/></label><small>Номер виден сотрудникам вашего формата в справочнике и профиле участника доступного чата. Действующие сотрудники добавляют его по желанию.</small><FormError message={error||form.error}/><button className="button secondary" disabled={!loaded||form.busy}>{form.busy?'Сохраняем…':'Сохранить телефон'}</button>{saved&&<p role="status">Телефон сохранён.</p>}</form>;
}
