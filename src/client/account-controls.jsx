import './photo-viewer.css';
import {useRequestSignal} from './request-signal.js';
import {StaffPhoneEditor} from './staff-phone-editor.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeftRight,ImagePlus,LogOut,Trash2,UserRound} from 'lucide-react';
import {canRemoveMember} from '../account-rights.js';
import {roleName} from '../roles.js';
import {formats} from '../collections.js';
import {api,Avatar,Dialog,FormError,IconButton} from './ui.jsx';
import {emailAuth} from './email-session.js';
import {broadcastRemoval,clearDeviceData,stopDevicePush} from './account-device.js';
import {forgetLetterCodes} from './letter-access.jsx';
import {forgetAlarmSettings} from './alarms.jsx';
import {deferredPage,PageContent} from './deferred-page.jsx';
import './account-controls.css';
import {DevicePermissionLinks} from './android-notice-setup.jsx';
import {WorkplaceSetting} from './workplace.jsx';
import {workplaceDescription} from '../internal-workplaces.js';
// The account menu is part of startup, the full viewer is only needed on demand.
const ProfileViewer=deferredPage(()=>import('./photo-viewer.jsx'),null,'PhotoViewer');
function ProfilePreview({src}){
  const [opened,setOpened]=useState(false);
  return <>
    <button className="photo-preview profile-photo-action button secondary" type="button" aria-haspopup="dialog"
      aria-label="Посмотреть фото «Фото профиля»" onClick={()=>setOpened(true)}><span>Посмотреть фото</span></button>
    {opened&&<ProfileViewer src={src} name="Фото профиля" onClose={()=>setOpened(false)}/>}
  </>;
}
const AvatarEditor=deferredPage(()=>import('./avatar-editor.jsx'),null,'AvatarEditor');

const AccountPassword=deferredPage(()=>import('./account-password.jsx'),null,'AccountPassword');

export function forgetAccountOnDevice(id){
  forgetLetterCodes(id);forgetAlarmSettings(id);return clearDeviceData(id);
}
export function AccountIdentity({viewer}){
  return <div className="profile-line"><Avatar id={viewer.id} version={viewer.avatar_version} name={viewer.name}/><div className="profile-identity-copy"><strong>{viewer.name}</strong><small>{roleName(viewer)}{viewer.account_email?' · '+viewer.account_email:''}</small>{Number(viewer.avatar_version)>0&&<ProfilePreview key={viewer.id+'/'+viewer.avatar_version} src={'/api/avatar/profile?'+new URLSearchParams({id:viewer.id,v:String(viewer.avatar_version)})}/>}</div></div>;
}
export function ProfilePhoto({viewer,refresh}){
  const [editing,setEditing]=useState(false);
  if(!viewer.staff_access)return null;
  if(editing)return <PageContent><AvatarEditor key={viewer.id+'/'+(viewer.avatar_revision||0)} kind="profile" target={viewer} refresh={refresh} onCancel={()=>setEditing(false)} onSaved={()=>setEditing(false)}/></PageContent>;
  return <button type="button" className="menu-choice" onClick={()=>setEditing(true)}><span className="icon-tile all"><ImagePlus size={21}/></span><span><strong>{viewer.avatar_version?'Изменить фотографию':'Добавить фотографию'}</strong></span></button>;
}
export function RemoveAccount({viewer,person,onCancel,onRemoved}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),lock=useRef(false);
  const [revision,setRevision]=useState(null);
  useEffect(()=>{
    const controller=new AbortController();
    setRevision(null);
    api('account/staff-profile?'+new URLSearchParams({id:person.id}),null,controller.signal).then(({person:current})=>{
      if(controller.signal.aborted)return;
      if(current.id!==person.id||current.role!==person.role||current.name!==person.name)throw Error('Профиль изменился. Обновите список.');
      setRevision(current.revision);
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[person.id,person.role,person.name]);
  async function remove(){
    if(lock.current||!revision)return;lock.current=true;setBusy(true);setError('');
    try{
      const result=await api('account/delete',{id:person.id,confirm:true,revision});
      if(!result.removed)throw new Error('Не удалось подтвердить перенос в архив. Проверьте список сотрудников.');
      await forgetAccountOnDevice(person.id);broadcastRemoval(person.id);
      await onRemoved();
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <section className="account-confirm" aria-label="Подтверждение переноса в архив">
    <div><Avatar id={person.id} version={person.avatar_version} name={person.name}/><span><strong>{person.name}</strong><small>{roleName(person)}</small></span></div>
    <p>Сотрудник исчезнет из активных списков. Доступ на всех устройствах, делегированные права, будущие смены и отложенные отправки будут отменены.</p>
    <p>Профиль и история работы сохранятся в архиве. Вернуть доступ сможет владелец через служебный запрос. Смены и делегированные права нужно будет назначить заново.</p>
    <FormError message={error}/><div className="button-row"><button type="button" className="button secondary" data-initial-focus="true" onClick={onCancel} disabled={busy}>Отмена</button>
      <button type="button" className="button danger-bg" onClick={remove} disabled={busy||!revision}>{busy?'Убираем…':'Убрать в архив'}</button></div>
  </section>;
}
export function AccountActions({viewer,onSignedOut,refresh,showEnrollment=true}){
  const signal=useRequestSignal(viewer.id+'/'+viewer.active_format);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),lock=useRef(false);
  useEffect(()=>{lock.current=false;setBusy(false);setError('');},[signal]);
  async function leave(switching){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      const stopped=await stopDevicePush(viewer,subscription=>api('push/device',{mode:'remove',subscription}));
      if(signal.aborted)return;await emailAuth('logout',{},'same-origin',signal);if(signal.aborted)return;onSignedOut({sites:viewer.auth_method==='sites',switching,pushStopped:stopped});
    }catch(e){if(!signal.aborted)setError(e.message);}finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  return <section className="account-actions email-logout" aria-label="Управление аккаунтом">    <DevicePermissionLinks/>
    {viewer.staff_access&&viewer.home_format&&<WorkplaceSetting key={viewer.id+'/'+viewer.home_format} viewer={viewer} refresh={refresh}/>}
    <PageContent><AccountPassword viewer={viewer} showEnrollment={showEnrollment}/></PageContent>

<div className="account-session-actions">
    <button type="button" className="menu-choice" disabled={busy} onClick={()=>leave(true)}><span className="icon-tile all"><ArrowLeftRight size={21}/></span><span><strong>Сменить аккаунт</strong></span></button>
    <button type="button" className="menu-choice" disabled={busy} onClick={()=>leave(false)}><span className="icon-tile all"><LogOut size={21}/></span><span><strong>Выйти из аккаунта</strong></span></button></div>
    <FormError message={error}/></section>;
}
export function ProfileButton({viewer,onSignedOut,refresh}){
  const [open,setOpen]=useState(false);
  return <div className="account-menu"><button className="button secondary" type="button" aria-haspopup="dialog" onClick={()=>setOpen(true)}><UserRound size={17}/>Профиль</button>
    {open&&<Dialog title="Профиль" onClose={()=>setOpen(false)}><div className="detail-stack"><AccountIdentity viewer={viewer}/>{viewer.staff_access&&<StaffPhoneEditor/>}<ProfilePhoto viewer={viewer} refresh={refresh}/><AccountActions viewer={viewer} onSignedOut={onSignedOut} refresh={refresh}/></div></Dialog>}</div>;
}
export function FestDirectory({viewer}){
  const [members,setMembers]=useState(null),[error,setError]=useState(''),[target,setTarget]=useState(null),[attempt,setAttempt]=useState(0),[query,setQuery]=useState('');
  useEffect(()=>{let alive=true;setMembers(null);setError('');api('account/team').then(result=>{if(alive)setMembers(result.members);}).catch(e=>{if(alive)setError(e.message);});return ()=>{alive=false;};},[viewer.id,viewer.active_format,attempt]);
  if(target)return <RemoveAccount key={target.id} viewer={viewer} person={target} onCancel={()=>setTarget(null)} onRemoved={()=>{setTarget(null);setAttempt(n=>n+1);}}/>;
  const visible=members?.filter(m=>canRemoveMember(viewer,m)&&(m.name+' '+(m.workplace_name?workplaceDescription(m):'')).toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')));
  return <div className="account-directory"><FormError message={error}/>{error?<button type="button" className="button secondary" onClick={()=>setAttempt(n=>n+1)}>Повторить</button>:!visible?<p role="status">Открываем список…</p>:<>
    <label className="field"><span>Найти сотрудника</span><input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    {visible.map(m=><div className="member-row" key={m.id}><Avatar id={m.id} version={m.avatar_version} name={m.name}/><span className="row-copy"><strong>{m.name}</strong><small>{roleName(m)} · {m.dual_access?'Оба формата':formats[m.home_format]}</small>{m.workplace_name&&<small>{workplaceDescription(m)}</small>}</span>
      <IconButton icon={Trash2} label={'Убрать сотрудника в архив · '+m.name} onClick={()=>setTarget(m)}/></div>)}
    {!visible.length&&<p className="muted">{query?'Совпадений нет.':'Нет сотрудников, которых можно убрать в архив.'}</p>}</>}</div>;
}
