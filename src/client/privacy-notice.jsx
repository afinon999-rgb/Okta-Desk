import {privacyHistory} from './privacy-history.js';
import React,{useEffect,useState} from 'react';
import {privacySections,privacyTitle} from '../privacy.js';
import {Dialog} from './ui.jsx';
export function PrivacyNotice({beforeSubmit=false}){
 const [open,setOpen]=useState(false);
 useEffect(()=>{if(open)return privacyHistory(()=>setOpen(false));},[open]);
 return <><button type="button" className="text-button privacy-notice-link" aria-haspopup="dialog" onClick={()=>setOpen(true)}>{beforeSubmit?'Обработка данных перед отправкой':privacyTitle}</button>
  {open&&<Dialog className="privacy-notice-dialog" title={privacyTitle} onClose={()=>setOpen(false)}><div className="detail-stack">
   {privacySections.map(section=><section key={section.title}><h3>{section.title}</h3><p>{section.text}</p></section>)}
   <a className="text-button" href="/privacy.html" target="_blank" rel="noopener noreferrer">Открыть памятку отдельной страницей</a>
   <button type="button" className="button secondary" onClick={()=>setOpen(false)}>Вернуться к анкете</button>
  </div></Dialog>}
 </>;
}
