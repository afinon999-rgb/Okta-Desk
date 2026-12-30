import React,{useEffect,useState} from 'react';
import {api,FormError,useSubmit} from './ui.jsx';

export function StaffPhoneEditor(){
  const [phone,setPhone]=useState(''),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
  useEffect(()=>{let active=true;api('account/phone').then(r=>{if(active){setPhone(r.person.phone);setLoaded(true);}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[]);
  const form=useSubmit(()=>api('account/phone',{phone}),()=>setSaved(true));
  return <form className="detail-stack" onSubmit={form.submit}><label className="field"><span>Телефон для коллег</span><input type="tel" autoComplete="tel" maxLength={40} value={phone} disabled={!loaded||form.busy} onChange={e=>{setPhone(e.target.value);setSaved(false);}}/></label><small>Необязательно. Номер видят коллеги вашего формата и участники совместных чатов, включая другой формат.</small><FormError message={error||form.error}/><button className="button secondary" disabled={!loaded||form.busy}>{form.busy?'Сохраняем…':'Сохранить телефон'}</button>{saved&&<p role="status">Телефон сохранён.</p>}</form>;
}
