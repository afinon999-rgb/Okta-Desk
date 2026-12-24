import {useRequestSignal} from './request-signal.js';
import React,{useEffect,useState} from 'react';
import {Banknote,CalendarDays,CalendarPlus,MessageSquarePlus,RefreshCw,Save,UserPlus} from 'lucide-react';
import {rosterReviewLabels} from '../schedule-rules.js';
import {branchLabel,cities} from '../collections.js';
import {defaultRoles,isLeader} from '../roles.js';
import {dayDelta,cafeDay,titleDay,validDay} from '../shared.js';
import {api,Dialog,Empty,Field,FormError,Select} from './ui.jsx';

import PayrollMatrix from './payroll-matrix.jsx';
import PayrollEntry from './payroll-entry.jsx';
import {payrollBreakdown,payrollPlaces,payrollAreas} from './payroll-breakdown.js';

const units=value=>String(value).replace('.',',');
const money=cents=>cents==null?'Сумма требует уточнения':new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'}).format(cents/100);
const date=day=>titleDay(day,{day:'numeric',month:'short',year:'numeric'});
const departments={bar:'Бар',kitchen:'Кухня'};
const fields={base:'За смену',morning:'Утро',evening:'Вечер'};
function defaultStart(){const today=cafeDay(),daysSinceSaturday=(new Date(today+'T12:00:00Z').getUTCDay()+1)%7;return dayDelta(today,-(daysSinceSaturday||7));}
export function RoleRates({role,onPendingChange,onBusyChange,onStateChange}){
  const signal=useRequestSignal(role.id),lock=React.useRef(false);
  const [open,setOpen]=useState(false),[requested,setRequested]=useState(0),[city,setCity]=useState('pyatigorsk'),[day,setDay]=useState(defaultStart);
  const [rates,setRates]=useState(null),[values,setValues]=useState({}),[error,setError]=useState(''),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[confirmed,setConfirmed]=useState(false);
  useEffect(()=>{if(!requested)return;let active=true;setError('');
    api('payroll/rates?role='+encodeURIComponent(role.id),undefined,signal).then(r=>{if(active)setRates(r.rates);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[role.id,requested]);
  const exact=rates?.find(x=>x.city===city&&x.day===day);
  useEffect(()=>{setValues(Object.fromEntries(Object.keys(fields).map(k=>[k,exact?.values[k]==null?'':String(exact.values[k]/100)])));},[exact,day,city]);
  const dirty=Object.keys(fields).some(key=>String(values[key]??'')!==String(exact?.values[key]==null?'':exact.values[key]/100));
  const phase=busy?(confirmed?'refreshing':'saving'):confirmed?'confirmed':dirty?'dirty':'clean';
  React.useLayoutEffect(()=>{onStateChange?.(phase);},[phase,onStateChange]);
  React.useLayoutEffect(()=>{onPendingChange?.(dirty||busy||confirmed);},[dirty,busy,confirmed,onPendingChange]);
  React.useLayoutEffect(()=>{onBusyChange?.(busy);return()=>onBusyChange?.(false);},[busy,onBusyChange]);
  async function save(){
    if(lock.current||busy||!rates||signal.aborted)return;lock.current=true;setBusy(true);setError('');setStatus(confirmed?'Обновляем список…':'Сохраняем ставку…');
    let saved=false;
    try{if(!confirmed)await api('payroll/rates',{role:role.id,city,day,...values,previous:exact?.body},signal);saved=true;setConfirmed(true);setStatus('Обновляем список…');const updated=await api('payroll/rates?role='+encodeURIComponent(role.id),undefined,signal);if(signal.aborted)return;setRates(updated.rates);setConfirmed(false);setStatus('Ставка сохранена.');}
    catch(e){if(signal.aborted)return;setError(saved?'Ставка сохранена, но список не обновился. Нажмите «Обновить список». '+e.message:e.message);setStatus('');}finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  return <fieldset className="permission-group"><legend>Ставка за смену</legend><button type="button" className="text-button role-rates-toggle" aria-expanded={open} onClick={()=>{if(!open&&!rates)setRequested(n=>n+1);setOpen(!open);}}><Banknote size={17}/>{open?'Свернуть':'Ставки по городам'}</button>
    {open&&<div className="ops-pay-form"><Field label="Город"><Select disabled={busy||confirmed||!rates} value={city} onChange={e=>setCity(e.target.value)}>{Object.entries(cities).map(([id,label])=><option key={id} value={id}>{label}</option>)}</Select></Field>
      <Field label="Действует с"><input disabled={busy||confirmed||!rates} type="date" value={day} onChange={e=>setDay(e.target.value)}/></Field>
      {Object.entries(fields).map(([key,label])=><Field key={key} label={label+', ₽'}><input disabled={busy||confirmed||!rates} inputMode="decimal" maxLength={11} value={values[key]||''} onChange={e=>setValues(v=>({...v,[key]:e.target.value}))}/></Field>)}
      {(error||status)&&<p role="status">{error||status}</p>}
      <button type="button" className="button secondary" disabled={busy||!rates||!day} onClick={save}>{confirmed?<RefreshCw size={16}/>:<Save size={16}/>} {confirmed?'Обновить список':'Сохранить ставку'}</button>
      <small>Для выбранных должностей с выбранной даты приоритет у ставок из «ЗП → Ставки и квалификация». Пустые ставки там требуют уточнения.</small>
      <small>Если утро или вечер оплачиваются по общей ставке, заполните только «За смену».</small>
      {rates?.filter(r=>r.city===city).map(r=><small key={r.day}>С {date(r.day)} · {Object.entries(r.values).filter(([,n])=>n!=null).map(([k,n])=>fields[k]+' '+money(n)).join(' · ')}</small>)}
      </div>}
    {!open&&(busy||confirmed)&&<p role="status">{busy?status:'Ставка сохранена, но список не обновился. Откройте «Ставки по городам» и нажмите «Обновить список».'}</p>}
    </fieldset>;
}
export default function Payroll({viewer}){
  const [matrixOpen,setMatrixOpen]=useState(false);
  const [place,setPlace]=useState(''),[department,setDepartment]=useState('');
  const [week,setWeek]=useState(''),[data,setData]=useState(null),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  const [comment,setComment]=useState(null),[text,setText]=useState(''),[busy,setBusy]=useState(false),[fault,setFault]=useState('');
  const [draft,setDraft]=useState(null),[chosenDay,setChosenDay]=useState(cafeDay);
  const allowed=isLeader(viewer)||viewer.payroll_grant,canWrite=(viewer.is_owner||viewer.payroll_grant)&&viewer.active_format==='brew';
  function begin(action){setFault('');setDraft({action,id:crypto.randomUUID()});}
  useEffect(()=>{let active=true;if(!allowed)return;setError('');setData(null);
    api('payroll?week='+week).then(r=>{if(active)setData(r);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[week,revision,allowed]);
  const report=data?.report,period=report?.start;
  const breakdown=report?payrollBreakdown(report,place,department):null;
  async function mutate(input){
    if(busy)return;setBusy(true);setFault('');
    try{await api('payroll',{...input,week:period});setComment(null);setDraft(null);setRevision(n=>n+1);}
    catch(e){setFault(e.message);}finally{setBusy(false);}
  }
  if(!allowed)return <Empty icon={Banknote} title="Раздел доступен руководству"/>;
  return <section className="ops-materials" aria-label="Заработная плата"><p className="muted"><CalendarDays size={16}/> Суббота — пятница. Отчёт формируется в субботу в 15:00 МСК.</p>
    {viewer.is_owner&&<button type="button" className="button secondary" onClick={()=>setMatrixOpen(true)}>Ставки и квалификация</button>}
    {matrixOpen&&viewer.is_owner&&<PayrollMatrix close={()=>setMatrixOpen(false)}/>}
    {canWrite&&<details><summary>Открыть другую неделю</summary><div className="ops-pay-form">
      <Field label="Дата нужной недели"><input type="date" value={chosenDay} onChange={e=>setChosenDay(e.target.value)}/></Field>
      <button type="button" className="button secondary" disabled={!validDay(chosenDay)} onClick={()=>{
        const offset=(new Date(chosenDay+'T12:00:00Z').getUTCDay()+1)%7;setWeek(dayDelta(chosenDay,-offset));
      }}>Открыть неделю</button></div></details>}
    {error&&<div role="alert"><FormError message={error}/><button className="text-button" onClick={()=>setRevision(n=>n+1)}>Повторить</button></div>}
    {!data&&!error&&<p role="status">Загружаем отчёт…</p>}
    {data&&!report&&<Empty icon={CalendarDays} title="За закрытую неделю пока нет сохранённого графика"/>}
    {report&&<><Field label="Неделя"><Select value={period} onChange={e=>setWeek(e.target.value)}>{data.weeks.map(w=><option key={w.day} value={w.day}>{date(w.day)} — {date(dayDelta(w.day,6))}</option>)}</Select></Field>
      {report.revision===null&&<p className="muted">График за эту неделю ещё не попал в ведомость.</p>}
      {canWrite&&<div className="form-actions"><button type="button" className="button secondary" onClick={()=>begin('add-person')}><UserPlus size={16}/>Добавить человека</button>
        <button type="button" className="button secondary" onClick={()=>begin('manual-shift')}><CalendarPlus size={16}/>Добавить смену</button>
        <button type="button" className="button secondary" onClick={()=>begin('bonus')}><Banknote size={16}/>Начислить премию</button></div>}
      <div className="payroll-filters"><div className="filters" role="group" aria-label="Точка расчёта">{payrollPlaces.map(([id,label])=><button type="button" key={id} aria-pressed={place===id} className={place===id?'selected':''} onClick={()=>setPlace(id)}>{label}</button>)}</div>
        <div className="filters" role="group" aria-label="Отдел расчёта">{payrollAreas.map(([id,label])=><button type="button" key={id} aria-pressed={department===id} className={department===id?'selected':''} onClick={()=>setDepartment(id)}>{label}</button>)}</div></div>
      <section aria-label="Сводка расчёта" className="panel ops-records payroll-summary"><h3>По выбранным условиям</h3>
        <p className="payroll-total">{money(breakdown.unknown&&breakdown.known===0?null:breakdown.known)}</p>
        {(breakdown.unknown>0||breakdown.withdrawn>0)&&<p className="payroll-note">{[breakdown.unknown>0&&'Есть суммы, требующие уточнения',breakdown.withdrawn>0&&'Отменённых записей '+breakdown.withdrawn].filter(Boolean).join(' · ')}</p>}
        <p className="payroll-reconcile">Общий итог ведомости · {money(breakdown.sourceTotal)} · {breakdown.difference===0?'Распределённые начисления сходятся с итогом':breakdown.difference==null?'Сверка требует уточнения':'Нераспределённая разница · '+money(breakdown.difference)}</p>
        {breakdown.buckets.map(row=><div className="payroll-breakdown-item" key={JSON.stringify([row.branch,row.area])}><p className="payroll-breakdown-row"><span>{row.branch?payrollPlaces.find(([id])=>id===row.branch)?.[1]||row.branch:'Без точки'} · {departments[row.area]||row.area||'Без отдела'}</span><strong>{row.unknown&&row.known===0?'—':money(row.known)}</strong></p>
          {(row.unknown>0||row.withdrawn>0||row.bonuses>0)&&<small>{[row.unknown>0&&'Есть незаполненные суммы',row.bonuses>0&&(row.bonuses===row.known?'Нераспределённая премия':'В том числе премии '+money(row.bonuses)),row.withdrawn>0&&'Отменено '+row.withdrawn].filter(Boolean).join(' · ')}</small>}
        </div>)}
        {(place||department)&&<small>Нераспределённые премии и начисления без точки или отдела входят в общий итог недели. Для их просмотра выберите «Все точки» и «Все». Общие замечания остаются ниже.</small>}
      </section>
      <div className="panel ops-records">{breakdown.employees.length===0&&!breakdown.unmatched.length&&<p>{place||department?'По выбранным условиям записей нет.':'На этой неделе смен нет.'}</p>}
      {breakdown.employees.map(person=><article key={person.id}><h3>{person.name}</h3><p>Бар · {units(person.bar)} &nbsp; Кухня · {units(person.kitchen)}{person.unpaid>0&&' · Не оплачивается '+units(person.unpaid)}</p>
        <strong>{person.pending.length&&!person.lines.some(row=>Number.isSafeInteger(row.paid))&&!person.manual?.some(row=>row.status==='ready'&&Number.isSafeInteger(row.paid))?'Сумма ожидает уточнения':(person.pending.length?'По рассчитанным начислениям · ':'')+money(person.total)}</strong>
        <details><summary>Смены и расчёт</summary>{person.lines.map((row,i)=><p key={i}>{date(row.day)} · {departments[row.area]} · {branchLabel(row.branch)} · {row.code} · {row.roleTitle||defaultRoles[row.role]?.title||row.role} · {row.paid==null?'Ставка не указана':money(row.paid)}</p>)}
          {person.pending.map((p,i)=><small key={i}>{p}</small>)}</details>
        {person.bonuses>0&&<p>В том числе премии · {money(person.bonuses)}</p>}
        {person.manual?.map(entry=><div key={entry.id}><p>{date(entry.date)} · {entry.action==='bonus'?'Премия':'Ручная смена · '+departments[entry.area]+' · '+branchLabel(entry.branch)+' · '+units(entry.units)}
          {' · '+money(entry.paid)}{entry.status==='withdrawn'&&' · Отменено'}</p><small>{entry.author}{entry.note&&' · '+entry.note}</small>
          {canWrite&&(viewer.is_owner||data.manualPeople.some(p=>p.id===person.id))&&entry.status==='ready'&&<button type="button" className="text-button" onClick={()=>{setFault('');setDraft({action:'void-manual',id:entry.id.slice('pay-event:'.length),summary:person.name+' · '+date(entry.date)+' · '+money(entry.paid)});}}>Отменить запись</button>}</div>)}
        {report.comments.filter(c=>c.person===person.id).map((c,i)=><p key={i}>{c.author} · {c.text}</p>)}
        {isLeader(viewer)&&<button className="text-button" onClick={()=>{setComment({person:person.id,name:person.name,id:crypto.randomUUID()});setText('');setFault('');}}><MessageSquarePlus size={16}/>Комментарий</button>}</article>)}</div>
      {(breakdown.unmatched.length>0||breakdown.review.length>0)&&<section className="panel ops-records"><h3>Требует уточнения</h3>
        {breakdown.unmatched.map(item=><article key={JSON.stringify([item.area,item.branch,item.line,item.name])}><Field label={item.name+' · '+departments[item.area]+' · '+branchLabel(item.branch)+(item.line?' · строка '+item.line:'')}>{isLeader(viewer)&&<Select value="" disabled={busy} onChange={e=>{if(e.target.value)mutate({action:'alias',...item,person:e.target.value});}}>
          <option value="">Сопоставить по ФИО</option>{data.people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field><small>{item.shifts.map(s=>date(s.day)+' · '+s.code).join(' / ')}</small></article>)}
        {breakdown.review.map((r,i)=><small key={i}>{r.day} · {r.name||r.cell} · {rosterReviewLabels[r.reason]||r.reason}</small>)}</section>}
      {(place||department)&&<details><summary>Общие замечания и комментарии недели</summary>{report.employees.map(person=><div key={person.id}><strong>{person.name}</strong>{person.pending.map((text,i)=><p key={i}>{text}</p>)}{report.comments.filter(c=>c.person===person.id).map((c,i)=><p key={i}>{c.author} · {c.text}</p>)}</div>)}</details>}
      {!comment&&!draft&&<FormError message={fault}/>}</>}
    {draft&&report&&<PayrollEntry key={draft.id} draft={draft} report={report} people={data.manualPeople} locations={viewer.locations||[]}
      busy={busy} fault={fault} save={mutate} close={()=>{if(!busy)setDraft(null);}}/>}
    {comment&&<Dialog title={'Комментарий · '+comment.name} onClose={()=>{if(!busy)setComment(null);}}><form className="form" onSubmit={e=>{e.preventDefault();mutate({action:'comment',id:comment.id,person:comment.person,comment:text});}}>
      <Field label="Комментарий к расчёту"><textarea required rows={4} maxLength={1400} value={text} onChange={e=>setText(e.target.value)}/></Field>
      <small>Комментарий, в том числе о штрафе, не меняет сумму начисления.</small><FormError message={fault}/><button className="button primary" disabled={busy}>Сохранить</button></form></Dialog>}
  </section>;
}
