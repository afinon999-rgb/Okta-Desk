import React,{useId,useState} from 'react';
import {passwordLengthHint} from '../password-policy.js';
import {Eye,EyeOff} from 'lucide-react';
import {RequiredMark} from './ui.jsx';

export function PasswordField({requiredMark=false,isNew=false,name='password',label=isNew?'Новый пароль':'Пароль',hint=isNew,disabled=false}){
  const [shown,setShown]=useState(false),id=useId();
  return <div className="email-password"><label className="field" htmlFor={id}><span>{label}{requiredMark&&<RequiredMark/>}</span></label>
    <div><input id={id} name={name} required type={shown?'text':'password'} autoComplete={isNew?'new-password':'current-password'} disabled={disabled} spellCheck={false} autoCapitalize="none" aria-describedby={hint?id+'-hint':undefined}/>
      <button type="button" aria-controls={id} aria-label={(shown?'Скрыть пароль':'Показать пароль')+' · '+label} aria-pressed={shown} disabled={disabled} onClick={()=>setShown(!shown)}>{shown?<EyeOff size={18}/>:<Eye size={18}/>}</button></div>
    {hint&&<small id={id+'-hint'}>{passwordLengthHint}</small>}
  </div>;
}
