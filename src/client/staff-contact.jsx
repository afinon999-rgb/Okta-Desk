import {presentSessionDialog} from './session-dialog.js';
import {OwnerProfile} from './owner-profile.jsx';
import {PhotoPreview} from './photo-viewer.jsx';
import React,{useEffect,useId,useRef,useState} from 'react';
import {canContactDirect,contactDirectAction} from './contact-direct.js';
import {canDirectText} from '../roles.js';
import {goto} from './navigation.js';
import {workplaceDescription} from '../internal-workplaces.js';
import {api,Avatar,FormError,useSubmit} from './ui.jsx';
export function StaffContact({id,topic,onClose,onSaved,chat,directory}){
  const panel=useRef(null),close=useRef(onClose),titleId=useId();close.current=onClose;
  const [data,setData]=useState(null),[error,setError]=useState(''),[directError,setDirectError]=useState(''),[opening,setOpening]=useState(false);
  const directoryRequest=useRef(null),editBusy=useRef(false);
  const [editing,setEditing]=useState(false);
  const latest=useRef(null),operation=useRef(null),alive=useRef(true);
  latest.current={id,directory,data:chat?.data,refresh:chat?.refresh,readBlocked:chat?.blocked,topic:chat?.topic,person:data,blocked:chat?.blocked?.()||''};
  function dismiss(){if(editBusy.current)return;alive.current=false;directoryRequest.current?.abort();operation.current?.cancel();operation.current=null;close.current();}
  async function writeDirectory(){
    if(opening||directoryRequest.current||!alive.current||!directory?.viewer||!canDirectText(directory.viewer))return;
    const scope=[directory.viewer.id,directory.viewer.active_format,id],controller=new AbortController();directoryRequest.current=controller;setOpening(true);setDirectError('');
    const current=()=>alive.current&&!controller.signal.aborted&&scope.every((value,index)=>value===[latest.current.directory?.viewer.id,latest.current.directory?.viewer.active_format,latest.current.id][index]);
    try{
      const room=await api('direct',{person_id:id},controller.signal);if(!current())return;
      const fresh=await api('state?chat=1&tasks=venue&home_pins=0&materials=cards&compact=1',null,controller.signal);if(!current())return;
      if(fresh.viewer?.id!==scope[0]||fresh.viewer?.active_format!==scope[1]||!fresh.rooms?.some(row=>row.id===room.id&&row.kind==='direct'&&row.peer_id===id))throw Error('Не удалось подтвердить личную переписку. Повторите позже.');
      dismiss();goto('topics',room.id);
    }catch(error){if(current())setDirectError(error.message);}finally{if(directoryRequest.current===controller)directoryRequest.current=null;if(current())setOpening(false);}
  }
  function writePersonally(){
    if(!alive.current)return;
    if(!operation.current)operation.current=contactDirectAction({read:()=>alive.current?{...latest.current,blocked:latest.current.readBlocked?.()||''}:null,request:api,refresh:()=>latest.current.refresh(),close:dismiss,navigate:id=>goto('topics',id),onBusy:setOpening,onError:setDirectError});
    void operation.current.open();
  }
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;directoryRequest.current?.abort();operation.current?.cancel();operation.current=null;};},[]);
  useEffect(()=>{
    const dialog=panel.current,focused=document.activeElement,release=presentSessionDialog(dialog);
    const key=e=>{if(!dialog.open||document.activeElement?.closest('dialog')!==dialog||!['Escape','Tab'].includes(e.key))return;e.stopImmediatePropagation();if(e.key==='Escape'){e.preventDefault();dismiss();}};
    document.addEventListener('keydown',key,true);
    return()=>{document.removeEventListener('keydown',key,true);release();if(focused?.isConnected)focused.focus({preventScroll:true});};
  },[]);
  useEffect(()=>{let active=true;setData(null);setError('');api('account/contact?'+new URLSearchParams({id,...topic&&{topic_id:topic}})).then(r=>{if(active){if(r.person?.id!==id)throw Error('Профиль изменился. Откройте его заново.');setData(r.person);}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[id,topic]);
  return <dialog ref={panel} className="dialog staff-contact-dialog" aria-labelledby={titleId} onCancel={e=>{e.preventDefault();dismiss();}} onClick={e=>{if(e.target===e.currentTarget){const box=e.currentTarget.getBoundingClientRect();if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)dismiss();}}}><div className="dialog-head"><h2 id={titleId}>{editing?'Изменить профиль':data?.name||'Профиль сотрудника'}</h2><button type="button" className="text-button staff-contact-close" aria-label="Закрыть" onClick={dismiss}>Закрыть</button></div><FormError message={error}/>{data?editing?<OwnerProfile id={id} detailsOnly onBusyChange={busy=>{editBusy.current=busy;}} onCancel={()=>setEditing(false)} onSaved={async()=>{await onSaved?.();await chat?.refresh?.();editBusy.current=false;setEditing(false);dismiss();}}/>:<div className="detail-stack staff-contact-profile"><Avatar className="staff-contact-avatar" id={data.id} name={data.name} version={data.avatar_version} chat={Boolean(topic)}/>{Number(data.avatar_version)>0&&<PhotoPreview src={'/api/avatar/profile?'+new URLSearchParams({id:data.id,v:String(data.avatar_version),...(topic&&{chat:'1'})})} name={'Фото · '+data.name}><span className="button secondary">Посмотреть фото</span></PhotoPreview>}<p>{workplaceDescription(data)}</p>{chat?<><div className="staff-contact-chat-actions">{canContactDirect(latest.current)&&<button type="button" className="button primary" disabled={opening||Boolean(latest.current.blocked)} aria-busy={opening} aria-describedby={latest.current.blocked?titleId+'-direct-note':undefined} onClick={writePersonally}>{opening?'Открываем…':'Написать лично'}</button>}{data.phone?<a className="button secondary" href={'tel:'+data.phone}>Позвонить · {data.phone}</a>:<p>Телефон не указан.</p>}</div>{canContactDirect(latest.current)&&latest.current.blocked&&<p id={titleId+'-direct-note'} className="muted">{latest.current.blocked}</p>}<FormError message={directError}/></>:directory?<div className="staff-contact-chat-actions">{id!==directory.viewer.id&&canDirectText(directory.viewer)&&<button type="button" className="button primary" disabled={opening} aria-busy={opening} onClick={writeDirectory}>{opening?'Открываем…':'Написать лично'}</button>}{data.phone?<a className="button secondary" href={'tel:'+data.phone}>Позвонить · {data.phone}</a>:<p>Телефон не указан.</p>}<FormError message={directError}/></div>:data.phone?<a className="button primary" href={'tel:'+data.phone}>Позвонить · {data.phone}</a>:<p>Телефон не указан.</p>}{data.can_edit_profile&&<button type="button" className="button secondary" onClick={()=>setEditing(true)}>Изменить профиль</button>}</div>:!error&&<p role="status">Открываем профиль…</p>}</dialog>;
}
export function StaffPhoneEditor(){
  const [phone,setPhone]=useState(''),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
  useEffect(()=>{let active=true;api('account/phone').then(r=>{if(active){setPhone(r.person.phone);setLoaded(true);}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[]);
  const form=useSubmit(()=>api('account/phone',{phone}),()=>setSaved(true));
  return <form className="detail-stack" onSubmit={form.submit}><label className="field"><span>Телефон для коллег</span><input type="tel" autoComplete="tel" maxLength={40} value={phone} disabled={!loaded||form.busy} onChange={e=>{setPhone(e.target.value);setSaved(false);}}/></label><small>Необязательно. Номер видят коллеги вашего формата и участники совместных чатов, включая другой формат.</small><FormError message={error||form.error}/><button className="button secondary" disabled={!loaded||form.busy}>{form.busy?'Сохраняем…':'Сохранить телефон'}</button>{saved&&<p role="status">Телефон сохранён.</p>}</form>;
}
