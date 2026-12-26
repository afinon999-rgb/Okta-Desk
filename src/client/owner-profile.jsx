import {readDateText} from './date-value.js';
import {DateInput} from './date-input.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {formats} from '../collections.js';
import {canManageProfiles,ownerRoleId,ownerTitle} from '../roles.js';
import {genders} from '../registration.js';
import {cafeDay} from '../shared.js';
import {api,Avatar,Field,FormError,SaveButton,Select,useSubmit} from './ui.jsx';
import {WorkplaceField,workplaceValues} from './workplace.jsx';

function ProfileFields({person:original,roles,onSaved,reload,detailsOnly,onCancel,onBusyChange}){
  const person=detailsOnly?{...original,can_assign:false,can_manage_owner:false}:original;
  const form=useRef(null),[selectedRole,setSelectedRole]=useState(person.is_owner?ownerRoleId:person.role);
  const {busy,error,submit}=useSubmit(()=>{
    const fields=new FormData(form.current);
    const values={...Object.fromEntries(fields),birth_date:readDateText(fields.get('birth_date')||'')};
    if(fields.has('workplace')){
      const places=workplaceValues(fields);
      if(!places.workplace&&person.workplace)throw Error('Выберите хотя бы одно место работы.');
      if(places.workplace)Object.assign(values,places);
      else {delete values.workplace;delete values.workplaces;}
    }
    if(person.can_manage_owner)values.dual_access=values.dual_access==='on';
    if(person.can_manage_owner){
      values.owner_access=values.role===ownerRoleId;
      if(values.owner_access)values.role=person.role;
    }
    return api('account/staff-profile',{...values,id:person.id,revision:person.revision});
  },onSaved,{onBusyChange});
  return <form ref={form} className="form owner-profile-form" onSubmit={submit}><fieldset disabled={busy} className="submit-fields">
    <div className="profile-line"><Avatar id={person.id} version={person.avatar_version} name={person.name}/><div className="profile-login"><strong>{person.email||person.name}</strong><small>{person.email?'Почта для входа · ':''}{formats[person.home_format]}</small></div></div>
    <Field label="Фамилия, имя и отчество"><input name="full_name" required maxLength={120} defaultValue={person.full_name}/></Field>
    <Field label="Имя в команде"><input name="name" required maxLength={80} defaultValue={person.name}/></Field>
    <div className="registration-pair">
      <DateInput label="Дата рождения" name="birth_date" autoComplete="off" required defaultValue={person.birth_date} max={cafeDay()}/>
      <Field label="Пол"><Select name="gender" required defaultValue={person.gender}><option disabled value="">Выберите</option>
        {Object.entries(genders).map(([id,title])=><option key={id} value={id}>{title}</option>)}</Select></Field>
    </div>
    <WorkplaceField colleague={!person.is_self} format={person.home_format} initial={person.workplace||''} initialPlaces={person.workplaces} required={Boolean(person.workplace)}/>
    {person.is_owner&&!person.can_assign&&<Field label="Роль сотрудника"><input readOnly value={ownerTitle}/></Field>}
    {person.can_assign&&<fieldset className="profile-permissions"><legend>Должность и доступ</legend>
      <Field label="Роль сотрудника"><Select name="role" required value={selectedRole} onChange={event=>setSelectedRole(event.target.value)}>{roles.map(role=>
        <option key={role.id} value={role.id}>{role.title}</option>)}</Select></Field>
      {person.can_manage_owner&&<label className="dual-check"><input type="checkbox" name="dual_access" defaultChecked={Boolean(person.dual_access)} disabled={selectedRole===ownerRoleId}/>
        <span>Доступ к Окта-Брю и Окта-Фест{selectedRole===ownerRoleId&&<small className="muted">Владельцу доступны оба формата.</small>}</span></label>}
    </fieldset>}
    {person.can_view_owner_note&&<Field label="Заметка владельца"><textarea name="owner_note" rows={3} maxLength={1500} defaultValue={person.owner_note||''}/>
      <small className="muted">Видна только владельцу.</small></Field>}
    <FormError message={error}/><div className="form-actions">{error&&<button type="button" className="text-button" onClick={reload}>Открыть заново</button>}{onCancel&&<button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Отмена</button>}<SaveButton busy={busy}>{detailsOnly?'Сохранить':'Сохранить профиль'}</SaveButton></div>
  </fieldset></form>;
}

function ProfileExtras({id,viewer}){
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[rateConfirmed,setRateConfirmed]=useState(false),[pending,setPending]=useState(null);
  const form=useRef(null),token=useRef(crypto.randomUUID());
  useEffect(()=>{let live=true;api('account/profile-extras?'+new URLSearchParams({id})).then(x=>{if(live)setData(x);}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[id]);
  async function send(input){if(busy||input.action==='rate'&&!rateConfirmed)return;setBusy(true);setError('');try{setData(await api('account/profile-extras',{id,confirm:true,...input}));setRateConfirmed(false);setPending(null);token.current=crypto.randomUUID();}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <section className="detail-stack"><h3>{viewer.is_owner&&Boolean(data?.person.eligible)?'Личная ставка и отдельные полномочия':'Личная ставка'}</h3>{data&&<>
    <p>{data.person.name} · Окта-Брю</p>
    <p className="muted">Личная ставка справочная и не пересчитывает ведомость. Общие правила начислений не изменяются.</p>
    {viewer.is_owner&&Boolean(data.person.eligible)&&<div className="detail-stack">{[['profiles','доступ к анкетам','Отдельное право на анкеты своего отдела. Отзыв этого права не отменяет доступ, который даёт должность.'],['payroll','доступ к ЗП','ЗП всей Окта-Брю, включая ручные начисления и личные ставки']].map(([scope,name,label])=><div key={scope}><p>{label}</p><button type="button" className="button secondary" disabled={busy||Boolean(pending)} onClick={()=>{setRateConfirmed(false);setError('');setPending({action:data.granted[scope]?'revoke':'grant',scope,role:data.person.role,label,title:(data.granted[scope]?'Отозвать ':'Выдать ')+name});}}>{data.granted[scope]?'Отозвать ':'Выдать '}{name}</button></div>)}</div>}
    {pending&&<div className="detail-stack" role="group" aria-label="Подтверждение полномочия"><strong>{pending.title}</strong><p>Получатель — {data.person.name} · Окта-Брю</p><p>{pending.label}</p><div className="button-row"><button type="button" className="button primary" disabled={busy} onClick={()=>send({action:pending.action,scope:pending.scope,role:pending.role})}>Подтвердить</button><button type="button" className="button secondary" disabled={busy} onClick={()=>{setPending(null);setError('');}}>Отмена</button></div></div>}

    <form className="form profile-rate-form" ref={form} onSubmit={e=>{e.preventDefault();send({action:'rate',token:token.current,...Object.fromEntries(new FormData(form.current))});}}><fieldset disabled={busy||Boolean(pending)}>
      <Field label="Сумма в рублях"><input name="amount" inputMode="decimal" required/></Field>
      <Field label="Единица ставки"><Select name="unit" required defaultValue=""><option value="" disabled>Выберите единицу</option><option>за час</option><option>за смену</option><option>за месяц</option></Select></Field>
      <label><input type="checkbox" checked={rateConfirmed} onChange={e=>setRateConfirmed(e.target.checked)}/> Подтверждаю сохранение справочной ставки</label>
      <SaveButton busy={busy} disabled={!rateConfirmed||Boolean(pending)}>Сохранить справочную ставку</SaveButton>
      </fieldset>
    </form>
    <ul>{data.rates.map(rate=><li key={rate.id}>{new Intl.DateTimeFormat('ru-RU').format(rate.created_at)} · {(rate.amount/100).toLocaleString('ru-RU')} ₽ {rate.unit}</li>)}</ul>
  </>}<FormError message={error}/></section>;
}

export function OwnerProfile({id,onSaved,viewer,detailsOnly,onCancel,onBusyChange}){
  const [record,setRecord]=useState(null),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[profileUnavailable,setProfileUnavailable]=useState(false);
  const retry=()=>setAttempt(n=>n+1);
  useEffect(()=>{
    if(viewer?.payroll_grant&&!canManageProfiles(viewer))return;
    let live=true;setRecord(null);setError('');setProfileUnavailable(false);
    api('account/staff-profile?'+new URLSearchParams({id})).then(data=>{if(live)setRecord(data);})
      .catch(e=>{if(live){if(e.status===403&&viewer?.payroll_grant)setProfileUnavailable(true);else setError(e.message);}});
    return ()=>{live=false;};
  },[id,attempt]);
  if(profileUnavailable||viewer?.payroll_grant&&!canManageProfiles(viewer))return <ProfileExtras key={id} id={id} viewer={viewer}/>;
  if(error)return <div><FormError message={error}/><button className="button secondary" onClick={retry}>Повторить</button></div>;
  return record?.person.id===id?<><ProfileFields key={id+'/'+attempt} {...record} detailsOnly={detailsOnly} onCancel={onCancel} onBusyChange={onBusyChange} onSaved={onSaved} reload={retry}/>{!detailsOnly&&viewer&&(viewer.is_owner||viewer.payroll_grant)&&viewer.active_format==='brew'&&id!==viewer.id&&!record.person.is_owner&&record.person.home_format==='brew'&&<ProfileExtras key={id} id={id} viewer={viewer}/>}</>:<p role="status">Открываем анкету…</p>;
}
