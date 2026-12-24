import React,{useState} from 'react';
import {privacySections,privacyTitle} from '../privacy.js';
import {Dialog} from './ui.jsx';
export function PrivacyNotice({beforeSubmit=false}){
 const [open,setOpen]=useState(false);
 return <><button type="button" className="text-button" aria-haspopup="dialog" onClick={()=>setOpen(true)}>{beforeSubmit?'Обработка данных перед отправкой':privacyTitle}</button>
  {open&&<Dialog title={privacyTitle} onClose={()=>setOpen(false)}><div className="detail-stack">
   {privacySections.map(section=><section key={section.title}><h3>{section.title}</h3><p>{section.text}</p></section>)}
   <a className="text-button" href="/privacy.html" target="_blank" rel="noopener noreferrer">Открыть памятку отдельной страницей</a>
  </div></Dialog>}
 </>;
}
