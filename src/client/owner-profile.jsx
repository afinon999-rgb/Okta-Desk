import {readDateText} from './date-value.js';
import {DateInput} from './date-input.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {formats} from '../collections.js';
import {ownerRoleId,ownerTitle} from '../roles.js';
import {genders} from '../registration.js';
import {cafeDay} from '../shared.js';
import {api,Avatar,Field,FormError,SaveButton,Select,useSubmit} from './ui.jsx';
import {WorkplaceField,workplaceValues} from './workplace.jsx';

function ProfileFields({person,roles,onSaved,reload}){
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
    if(person.can_assign)values.dual_access=values.dual_access==='on';
    if(person.can_manage_owner){
      values.owner_access=values.role===ownerRoleId;
      if(values.owner_access)values.role=person.role;
    }
    return api('account/staff-profile',{...values,id:person.id,revision:person.revision});
  },onSaved);
  return <form ref={form} className="form owner-profile-form" onSubmit={submit}>
    <div className="profile-line"><Avatar id={person.id} version={person.avatar_version} name={person.name}/><div className="profile-login"><strong>{person.email}</strong><small>Почта для входа · {formats[person.home_format]}</small></div></div>
    <Field label="Фамилия, имя и отчество"><input name="full_name" required maxLength={120} defaultValue={person.full_name}/></Field>
    <Field label="Имя в команде"><input name="name" required maxLength={80} defaultValue={person.name}/></Field>
    <div className="registration-pair">
      <DateInput label="Дата рождения" name="birth_date" autoComplete="off" required defaultValue={person.birth_date} max={cafeDay()}/>
      <Field label="Пол"><Select name="gender" required defaultValue={person.gender}><option disabled value="">Выберите</option>
        {Object.entries(genders).map(([id,title])=><option key={id} value={id}>{title}</option>)}</Select></Field>
    </div>
    <WorkplaceField format={person.home_format} initial={person.workplace||''} initialPlaces={person.workplaces} required={Boolean(person.workplace)}/>
    {person.is_owner&&!person.can_assign&&<Field label="Роль сотрудника"><input readOnly value={ownerTitle}/></Field>}
    {person.can_assign&&<fieldset className="profile-permissions"><legend>Должность и доступ</legend>
      <Field label="Роль сотрудника"><Select name="role" required value={selectedRole} onChange={event=>setSelectedRole(event.target.value)}>{roles.map(role=>
        <option key={role.id} value={role.id}>{role.title}</option>)}</Select></Field>
      <label className="dual-check"><input type="checkbox" name="dual_access" defaultChecked={Boolean(person.dual_access)} disabled={selectedRole===ownerRoleId}/>
        <span>Доступ к Окта-Брю и Окта-Фест{selectedRole===ownerRoleId&&<small className="muted">Владельцу доступны оба формата.</small>}</span></label>
    </fieldset>}
    {person.can_view_owner_note&&<Field label="Заметка владельца"><textarea name="owner_note" rows={3} maxLength={1500} defaultValue={person.owner_note||''}/>
      <small className="muted">Видна только владельцу.</small></Field>}
    <FormError message={error}/><div className="form-actions">{error&&<button type="button" className="text-button" onClick={reload}>Открыть заново</button>}<SaveButton busy={busy}>Сохранить профиль</SaveButton></div>
  </form>;
}

export function OwnerProfile({id,onSaved}){
  const [record,setRecord]=useState(null),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const retry=()=>setAttempt(n=>n+1);
  useEffect(()=>{
    let live=true;setRecord(null);setError('');
    api('account/staff-profile?'+new URLSearchParams({id})).then(data=>{if(live)setRecord(data);})
      .catch(e=>{if(live)setError(e.message);});
    return ()=>{live=false;};
  },[id,attempt]);
  if(error)return <div><FormError message={error}/><button className="button secondary" onClick={retry}>Повторить</button></div>;
  return record?.person.id===id?<ProfileFields key={id+'/'+attempt} {...record} onSaved={onSaved} reload={retry}/>:<p role="status">Открываем анкету…</p>;
}
