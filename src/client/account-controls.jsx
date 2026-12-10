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
import {AvatarEditor} from './avatar-editor.jsx';

const AccountPassword=deferredPage(()=>import('./account-password.jsx'),null,'AccountPassword');

export function forgetAccountOnDevice(id){
  forgetLetterCodes(id);forgetAlarmSettings(id);return clearDeviceData(id);
}
export function AccountIdentity({viewer}){
  return <div className="profile-line"><Avatar id={viewer.id} version={viewer.avatar_version} name={viewer.name}/><div><strong>{viewer.name}</strong><small>{roleName(viewer)}{viewer.account_email?' · '+viewer.account_email:''}</small></div></div>;
}
export function ProfilePhoto({viewer,refresh}){
  const [editing,setEditing]=useState(false);
  if(!viewer.staff_access)return null;
  if(editing)return <AvatarEditor key={viewer.id+'/'+(viewer.avatar_revision||0)} kind="profile" target={viewer} refresh={refresh} onCancel={()=>setEditing(false)} onSaved={()=>setEditing(false)}/>;
  return <button type="button" className="button secondary" onClick={()=>setEditing(true)}><ImagePlus size={17}/>{viewer.avatar_version?'Изменить фотографию':'Добавить фотографию'}</button>;
}
export function RemoveAccount({viewer,person,onCancel,onRemoved}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),lock=useRef(false);
  const self=person.id===viewer.id;
  async function remove(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      const result=await api('account/delete',{id:person.id,confirm:true});
      if(!result.removed)throw new Error('Не удалось подтвердить удаление. Проверьте список сотрудников.');
      await forgetAccountOnDevice(person.id);broadcastRemoval(person.id);
      if(self)void stopDevicePush(viewer,null);
      await onRemoved();
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <section className="account-confirm" aria-label="Подтверждение удаления аккаунта">
    <div><Avatar id={person.id} version={person.avatar_version} name={person.name}/><span><strong>{person.name}</strong><small>{roleName(person)}</small></span></div>
    <p>Профиль и достижения будут удалены. Вход прекратится на всех устройствах. В рабочих сообщениях и документах вместо имени появится «Удалённый сотрудник».</p>
    {self&&<p>Черновики чатов и сохранённые на этом устройстве коды анонимных писем будут очищены.</p>}
    <p><strong>Восстановить этот аккаунт не получится.</strong></p>
    <FormError message={error}/><div className="button-row"><button type="button" className="button secondary" data-initial-focus="true" onClick={onCancel} disabled={busy}>Отмена</button>
      <button type="button" className="button danger-bg" onClick={remove} disabled={busy}>{busy?'Удаляем…':'Удалить навсегда'}</button></div>
  </section>;
}
export function AccountActions({viewer,onSignedOut,refresh,showEnrollment=true}){
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),lock=useRef(false);
  async function leave(switching){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      const stopped=await stopDevicePush(viewer,subscription=>api('push/device',{mode:'remove',subscription}));
      await emailAuth('logout',{});onSignedOut({sites:viewer.auth_method==='sites',switching,pushStopped:stopped});
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  if(confirm)return <RemoveAccount viewer={viewer} person={viewer} onCancel={()=>setConfirm(false)} onRemoved={()=>onSignedOut({sites:viewer.auth_method==='sites',deleted:true})}/>;
  return <section className="account-actions email-logout" aria-label="Управление аккаунтом"><div>
    <button type="button" className="button secondary" disabled={busy} onClick={()=>leave(true)}><ArrowLeftRight size={17}/>Сменить аккаунт</button>
    <button type="button" className="button secondary" disabled={busy} onClick={()=>leave(false)}><LogOut size={17}/>Выйти из аккаунта</button></div>
    <DevicePermissionLinks/>
    {viewer.staff_access&&viewer.home_format&&<WorkplaceSetting key={viewer.id+'/'+viewer.home_format} viewer={viewer} refresh={refresh}/>}
    <PageContent><AccountPassword viewer={viewer} showEnrollment={showEnrollment}/></PageContent>
    {viewer.is_owner?<p className="account-owner-note">Аккаунт основного владельца защищён от удаления.</p>:<button type="button" className="account-delete-link" disabled={busy} onClick={()=>{setError('');setConfirm(true);}}><Trash2 size={16}/>Удалить мой аккаунт</button>}
    <FormError message={error}/></section>;
}
export function ProfileButton({viewer,onSignedOut,refresh}){
  const [open,setOpen]=useState(false);
  return <div className="account-menu"><button className="button secondary" type="button" aria-haspopup="dialog" onClick={()=>setOpen(true)}><UserRound size={17}/>Профиль</button>
    {open&&<Dialog title="Профиль" onClose={()=>setOpen(false)}><div className="detail-stack"><AccountIdentity viewer={viewer}/><ProfilePhoto viewer={viewer} refresh={refresh}/><AccountActions viewer={viewer} onSignedOut={onSignedOut} refresh={refresh}/></div></Dialog>}</div>;
}
export function FestDirectory({viewer}){
  const [members,setMembers]=useState(null),[error,setError]=useState(''),[target,setTarget]=useState(null),[attempt,setAttempt]=useState(0),[query,setQuery]=useState('');
  useEffect(()=>{let alive=true;setMembers(null);setError('');api('account/team').then(result=>{if(alive)setMembers(result.members);}).catch(e=>{if(alive)setError(e.message);});return ()=>{alive=false;};},[viewer.id,viewer.active_format,attempt]);
  if(target)return <RemoveAccount key={target.id} viewer={viewer} person={target} onCancel={()=>setTarget(null)} onRemoved={()=>{setTarget(null);setAttempt(n=>n+1);}}/>;
  const visible=members?.filter(m=>canRemoveMember(viewer,m)&&(m.name+' '+(m.workplace_name?workplaceDescription(m):'')).toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')));
  return <div className="account-directory"><FormError message={error}/>{error?<button type="button" className="button secondary" onClick={()=>setAttempt(n=>n+1)}>Повторить</button>:!visible?<p role="status">Открываем список…</p>:<>
    <label className="field"><span>Найти сотрудника</span><input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    {visible.map(m=><div className="member-row" key={m.id}><Avatar id={m.id} version={m.avatar_version} name={m.name}/><span className="row-copy"><strong>{m.name}</strong><small>{roleName(m)} · {m.dual_access?'Оба формата':formats[m.home_format]}</small>{m.workplace_name&&<small>{workplaceDescription(m)}</small>}</span>
      <IconButton icon={Trash2} label={'Удалить аккаунт · '+m.name} onClick={()=>setTarget(m)}/></div>)}
    {!visible.length&&<p className="muted">{query?'Совпадений нет.':'Нет доступных для удаления аккаунтов.'}</p>}</>}</div>;
}
