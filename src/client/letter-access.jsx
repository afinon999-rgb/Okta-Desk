import React from 'react';
import {Mail} from 'lucide-react';
import {IconButton} from './ui.jsx';

const receipts=new Map();
export function forgetLetterCodes(id){receipts.delete(id);}
export function stored(account){
  let saved=[];try{saved=JSON.parse(localStorage.getItem('okta-letters/'+account)||'[]');}catch{}
  const values=new Map((receipts.get(account)||[]).map(r=>[r.id,r]));
  if(Array.isArray(saved))for(const r of saved)if(r?.id&&r?.key)values.set(r.id,r);
  return [...values.values()];
}
export function remember(account,ref){
  const all=stored(account).filter(r=>r.id!==ref.id);all.push(ref);receipts.set(account,all);
  try{localStorage.setItem('okta-letters/'+account,JSON.stringify(all));return true;}catch{return false;}
}

export function MailButton({owner,account,count=0,onClick}){
  if(!owner)return <button className="button secondary write-owner" onClick={onClick}><Mail size={17}/>{stored(account).length?'Мои письма и ответы':'Написать владельцу'}</button>;
  const label='Анонимные письма владельцу'+(count?' · непрочитанных '+count:'');
  return <IconButton className="mailbox-button" icon={Mail} label={label} onClick={onClick}>
    {count>0&&<span aria-hidden="true" className="activity-count">{count>99?'99+':count}</span>}
  </IconButton>;
}
