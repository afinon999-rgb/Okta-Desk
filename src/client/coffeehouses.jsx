import React,{useState} from 'react';
import { MapPin,Phone,Pencil } from 'lucide-react';
import { branchById,phoneLabel } from '../collections.js';
import { api,Dialog,Field,FormError,IconButton,SaveButton,useSubmit } from './ui.jsx';

function PhoneForm({venue,close,onSaved}){
  const [phone,setPhone]=useState(phoneLabel(venue.phone));
  const suggested=!venue.phone&&branchById(venue.id)?.phone;
  const {busy,error,submit}=useSubmit(()=>api('venue',{id:venue.id,phone}),onSaved);
  return <Dialog title="Телефон кофейни" onClose={()=>{if(!busy)close();}}><form className="form" onSubmit={submit}>
    <p>{venue.place} · {venue.address}</p><Field label="Номер для связи"><input type="tel" required value={phone} onChange={e=>setPhone(e.target.value)} placeholder="+7 (___) ___-__-__"/></Field>
    {suggested&&phone!==phoneLabel(suggested)&&<button type="button" className="text-button" onClick={()=>setPhone(phoneLabel(suggested))}>Из справочника · {phoneLabel(suggested)}</button>}
    <FormError message={error}/><SaveButton busy={busy}>Сохранить номер</SaveButton></form></Dialog>;
}
export function Coffeehouses({viewer,refresh}){
  const [editing,setEditing]=useState(null);
  return <><section className="venue-grid" aria-label="Адреса и телефоны кофеен">{viewer.locations.map(v=><article key={v.id} className="venue-card panel">
    <div className="venue-head"><span className="work-link-icon"><MapPin size={22}/></span><h2>{v.place}</h2>
      {viewer.is_owner&&<IconButton icon={Pencil} label={(v.phone?'Изменить телефон · ':'Добавить телефон · ')+v.address} onClick={()=>setEditing(v)}/>}</div>
    <p>{v.address}</p><div className="venue-links">{v.phone?<a className="venue-phone" href={'tel:'+v.phone}><Phone size={17}/>{phoneLabel(v.phone)}</a>:<small className="muted">Телефон не указан</small>}
    {v.map&&<a className="text-button" href={'https://yandex.ru/maps/org/okta_bryu/'+v.map+'/'} target="_blank" rel="noreferrer">На карте</a>}</div>
  </article>)}</section>{editing&&<PhoneForm venue={editing} close={()=>setEditing(null)} onSaved={async()=>{await refresh();setEditing(null);}}/>}</>;
}
