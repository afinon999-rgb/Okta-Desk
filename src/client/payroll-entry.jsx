import React,{useState} from 'react';
import {branchLabel} from '../collections.js';
import {prepWorkplace} from '../internal-workplaces.js';
import {Dialog,Field,FormError,Select} from './ui.jsx';

const titles={'add-person':'Добавить человека','manual-shift':'Добавить смену','bonus':'Начислить премию'};
export default function PayrollEntry({draft,report,people,locations,busy,fault,save,close}){
  const [person,setPerson]=useState(''),[name,setName]=useState(''),[date,setDate]=useState(report.start);
  const [area,setArea]=useState('bar'),[branch,setBranch]=useState(''),[units,setUnits]=useState(1);
  const [amount,setAmount]=useState(''),[note,setNote]=useState('');
  const action=draft.action,adding=action==='add-person',shift=action==='manual-shift';
  const typed=person==='@typed',branches=area==='kitchen'?[...locations,prepWorkplace]:locations;
  if(action==='void-manual')return <Dialog title="Отменить ручную запись" onClose={close}>
    <p>{draft.summary}</p><p>Сумма будет исключена из итога. Запись об отмене останется в ведомости.</p>
    <FormError message={fault}/><button type="button" className="button primary" disabled={busy}
      onClick={()=>save({action,id:draft.id})}>Подтвердить отмену</button></Dialog>;
  const submit=e=>{
    e.preventDefault();
    save(adding?{action,...(typed?{name}:{person})}:{action,id:draft.id,person,date,amount,note,...(shift?{area,branch,units}:{})});
  };
  return <Dialog title={titles[action]} onClose={close}><form className="form" onSubmit={submit}>
    <Field label="Человек"><Select value={person} onChange={e=>setPerson(e.target.value)} required>
      <option value="" disabled>Выберите человека</option>
      {adding&&<option value="@typed">Ввести имя вручную</option>}
      {people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </Select></Field>
    {typed&&<Field label="Имя и фамилия"><input required value={name} maxLength={120} onChange={e=>setName(e.target.value)}/></Field>}
    {!adding&&<><Field label="Дата начисления"><input type="date" min={report.start} max={report.end} value={date} required onChange={e=>setDate(e.target.value)}/></Field>
      {shift&&<><Field label="Направление"><Select value={area} onChange={e=>{setArea(e.target.value);setBranch('');}}><option value="bar">Бар</option><option value="kitchen">Кухня</option></Select></Field>
        <Field label="Точка смены"><Select value={branch} onChange={e=>setBranch(e.target.value)} required>
          <option value="" disabled>Выберите точку</option>{branches.map(p=><option key={p.id} value={p.id}>{branchLabel(p.id,branches)}</option>)}</Select></Field>
        <Field label="Длительность"><Select value={String(units)} onChange={e=>setUnits(Number(e.target.value))}>
          <option value="1">Полная смена</option><option value="0.5">Половина смены</option></Select></Field></>}
      <Field label={shift?'Оплата за указанную смену, ₽':'Премия, ₽'}><input required inputMode="decimal" maxLength={10} value={amount} onChange={e=>setAmount(e.target.value)}/></Field>
      <Field label="Примечание"><textarea maxLength={400} rows={2} value={note} onChange={e=>setNote(e.target.value)}/></Field></>}
    <FormError message={fault}/><button className="button primary" disabled={busy||!person||(typed&&!name.trim())||(!adding&&(!date||!amount||shift&&!branch))}>Сохранить</button>
  </form></Dialog>;
}
