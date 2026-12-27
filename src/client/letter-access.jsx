import {loadLetterSettings,readDeviceSetting,writeDeviceSetting} from './mobile-settings.js';
import React,{useCallback,useEffect,useMemo,useState} from 'react';
import {Mail,MailPlus} from 'lucide-react';
import {IconButton,api} from './ui.jsx';

const receipts=new Map();
const storageKey=account=>'okta-letters/'+account;
const changed='okta-letter-access';
function notify(account){window.dispatchEvent(new CustomEvent(changed,{detail:account}));}
export function forgetLetterCodes(id){receipts.delete(id);}
export function stored(account){
  const values=new Map((receipts.get(account)||[]).map(r=>[r.id,r]));
  let saved;try{saved=JSON.parse(readDeviceSetting(storageKey(account))||'[]');}catch{}
  if(Array.isArray(saved))for(const r of saved){
    if(r?.id&&r?.key){
      const other=values.get(r.id);
      values.set(r.id,{id:r.id,key:r.key,seen:Math.max(r.seen||0,other?.key===r.key?other.seen||0:0)});
    }
  }
  return [...values.values()];
}
export async function remember(account,ref){
  let loaded=true;
  try{await loadLetterSettings(account);}catch{loaded=false;}
  const all=stored(account),old=all.find(r=>r.id===ref.id);
  const seen=Math.max(ref.seen||0,old?.key===ref.key?old.seen||0:0);
  const updated=[...all.filter(r=>r.id!==ref.id),{id:ref.id,key:ref.key,seen}];
  receipts.set(account,updated);
  const persisted=loaded&&writeDeviceSetting(storageKey(account),JSON.stringify(updated));
  if(!old||old.key!==ref.key||seen!==(old.seen||0))notify(account);
  return persisted;
}
export function markReplySeen(account,entry,seq){
  const saved=stored(account).find(item=>item.id===entry.id&&item.key===entry.key);
  if(saved&&seq>(saved.seen||0))remember(account,{...saved,seen:seq});
}

export function useMyLetters(account){
  const [result,setResult]=useState(null),[revision,updateSeen]=useState(0);
  const refresh=useCallback(()=>window.dispatchEvent(new CustomEvent('okta-letter-refresh',{detail:account})),[account]);
  useEffect(()=>{
    if(!account)return;
    const controller=new AbortController();
    let active=true,busy=false,pending=false;
    async function load(){
      if(document.hidden)return;
      if(busy){pending=true;return;}
      busy=true;
      try{
        await loadLetterSettings(account);
        if(!active)return;
        const keys=stored(account),items=[];
        for(let i=0;i<keys.length&&active;i+=40){
          const batch=keys.slice(i,i+40).map(({id,key})=>({id,key}));
          items.push(...(await api('letters/mine',{keys:batch},controller.signal)).items);
        }
        if(active)setResult(old=>!items.length&&old?.account===account&&old.items?.length===0&&!old.error?old:{account,items:items.sort((a,b)=>b.last_seq-a.last_seq),error:''});
      }catch(e){if(active)setResult(old=>({account,items:old?.account===account?old.items:null,error:e.message}));}
      finally{busy=false;if(active&&pending){pending=false;load();}}
    }
    function onLocal(event){if(event.detail===account)updateSeen(n=>n+1);}
    function onRequest(event){if(event.detail===account)load();}
    function onStorage(event){if(event.key===storageKey(account)){updateSeen(n=>n+1);load();}}
    load();
    const timer=setInterval(load,45000);
    window.addEventListener(changed,onLocal);
    window.addEventListener('okta-letter-refresh',onRequest);
    window.addEventListener('storage',onStorage);
    window.addEventListener('focus',load);
    document.addEventListener('visibilitychange',load);
    return ()=>{
      active=false;controller.abort();clearInterval(timer);
      window.removeEventListener(changed,onLocal);
      window.removeEventListener('okta-letter-refresh',onRequest);
      window.removeEventListener('storage',onStorage);
      window.removeEventListener('focus',load);
      document.removeEventListener('visibilitychange',load);
    };
  },[account]);
  const current=result?.account===account?result:null;
  const items=useMemo(()=>{
    if(!current?.items?.length)return current?.items??null;
    const seen=new Map(stored(account).map(r=>[r.id,r.seen||0]));
    return current.items.filter(item=>seen.has(item.id)).map(item=>({...item,unread:item.last_owner_seq>seen.get(item.id)}));
  },[current,account,revision]);
  return {items,error:current?.error||'',unread:items?.filter(item=>item.unread).length||0,refresh};
}

export function MailButton({owner,account,count=0,onClick,compact=false}){
  const badge=count>0&&<span aria-hidden="true" className="activity-count">{count>99?'99+':count}</span>;
  const label=owner?'Анонимные письма владельцу':stored(account).length?'Мои письма и ответы':'Написать владельцу';
  const accessible=label+(count?' · непрочитанных '+count:'');
  if(owner||compact)return <IconButton className="mailbox-button" icon={owner?Mail:MailPlus} label={accessible} onClick={onClick}>{badge}</IconButton>;
  return <button className="menu-choice write-owner" aria-label={accessible} onClick={onClick}><span className="icon-tile all"><Mail size={21}/></span><span><strong>{label}{count>0&&<b className="unread-letter">{count}</b>}</strong></span></button>;
}
