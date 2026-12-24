import {roleOptionLabel} from '../roles.js';
import React,{useEffect,useRef,useState} from 'react';
import {api,Dialog,Field,Select} from './ui.jsx';
import {emptyMatrix,matrixFields,matrixRoles,qualifications} from '../payroll-matrix.js';
import {cleanMatrixQualifications,editableMatrix,reconcileMatrixDrafts,sameMatrixDraft} from './payroll-matrix-drafts.js';
export default function PayrollMatrix({close}){
  const [data,setData]=useState(null),[drafts,setDrafts]=useState({}),[day,setDay]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const requestId=useRef(null),active=useRef(true),dirtyDays=useRef(new Set());
  useEffect(()=>{active.current=true;load();return ()=>{active.current=false;};},[]);
  const rules=drafts[day]||emptyMatrix();
  async function load(savedDay){
    try{const value=await api('payroll/matrix');if(!active.current)return;setData(value);setDay(previous=>[value.day,value.nextDay].includes(previous)?previous:value.day);
      setDrafts(previous=>{
        const next=reconcileMatrixDrafts(previous,dirtyDays.current,value,savedDay);
        dirtyDays.current=next.dirty;return next.drafts;
      });
      requestId.current=null;return true;
    }catch(e){if(active.current)setError(e.message);return false;}
  }
  function edit(update){requestId.current=null;setStatus('');setError('');setDrafts(all=>{const next=cleanMatrixQualifications({...all[day],...update},data.people);
      if(sameMatrixDraft(next,editableMatrix(data.byDay[day].rules,data.people)))dirtyDays.current.delete(day);else dirtyDays.current.add(day);
      return {...all,[day]:next};});}
  async function save(action='save'){
    if(busy||!data)return;setBusy(true);setError('');setStatus('Сохраняем настройки…');
    requestId.current??=crypto.randomUUID();
    try{await api('payroll/matrix',{id:requestId.current,previous:data.head,day,action,...action==='save'&&{rules:cleanMatrixQualifications(rules,data.people)}});const loaded=await load(day);if(active.current)setStatus(loaded?(action==='undo'?'Предыдущие настройки восстановлены.':'Настройки сохранены. Закрытые недели не изменились.'):'');}
    catch(e){if(active.current){setError(e.message);setStatus('');}}finally{if(active.current)setBusy(false);}
  }
  return <Dialog title="Ставки и квалификация" onClose={()=>{if(!busy)close();}}><form className="form payroll-matrix-form" onSubmit={e=>{e.preventDefault();save();}}>
    <p>Только для расчёта Окта-Брю. Квалификация не меняет права сотрудника. Для выбранных должностей с выбранной даты эти ставки имеют приоритет над разделом «Ставка за смену». Пустая сумма означает «Уточнить». Все суммы в рублях.</p>
    <div role="status" aria-live="polite">{!data?(error||'Загружаем настройки…'):''}</div>
    {data&&<fieldset disabled={busy} className="payroll-matrix-fields"><legend>Новая версия</legend>
      <Field label="Действует с"><Select value={day} onChange={e=>{requestId.current=null;setStatus('');setError('');setDay(e.target.value);}}><option value={data.day}>{data.day} · открытая неделя</option><option value={data.nextDay}>{data.nextDay} · следующая неделя</option></Select></Field>
      <label className="matrix-checkbox"><input type="checkbox" checked={rules.includeYam} onChange={e=>edit({includeYam:e.target.checked})}/>Включить Ям в расчёт</label>
      <details open><summary>Должности</summary><p>Выберите существующие должности. Старшего бариста сопоставьте с его должностью в справочнике.</p>
        {Object.entries(matrixRoles).map(([key,label])=><Field key={key} label={label}><Select value={rules.roles[key]||''} onChange={e=>edit({roles:{...rules.roles,[key]:e.target.value}})}><option value="">Не назначено — уточнить</option>{Object.values(data.roles).map(role=><option key={role.id} value={role.id}>{roleOptionLabel(role)}</option>)}</Select></Field>)}
      </details>
      <details open><summary>Ставки</summary><p>КМВ У / В 07–15 и 15–23, УО / ВО 09–15 и 15–21, ФО 09–21. Москва У / В 08–15:30 и 15:30–20. Москва УО / ВО 09–15 и 15–21, полный день 09–21. Кухня КМВ 07–21, Москва 08–21, ЗЦ 09–20. Время справочное и не меняет начисления.</p><div className="payroll-matrix-grid">{matrixFields.map(([key,label])=><Field key={key} label={label+', ₽'}><input inputMode="decimal" maxLength={11} value={rules.amounts[key]??''} onChange={e=>edit({amounts:{...rules.amounts,[key]:e.target.value}})}/></Field>)}</div></details>
      <details><summary>Трактовка отдельных отметок</summary><p>До подтверждения оставьте «Уточнить». У / В, УО / ВО и составные смены применяются отдельно по выбранной должности.</p>
        {['ФО','ФБ','Р'].map(code=><Field key={code} label={code}><Select value={rules.codes[code]} onChange={e=>edit({codes:{...rules.codes,[code]:e.target.value}})}><option value="clarify">Уточнить</option><option value="bar">Ставка У / В</option><option value="waiter">Ставка УО / ВО</option><option value="full">Полный день официанта</option></Select></Field>)}
      </details>
      <details><summary>Квалификация кухни</summary><p>Назначается владельцем вручную. До выбора станций — «Уточнить». Повышенная за стаж применяется только в КМВ.</p>
        {data.people.filter(p=>p.role===rules.roles.cook).map(p=><Field key={p.id} label={p.name}><Select value={rules.qualifications[p.id]||''} onChange={e=>edit({qualifications:{...rules.qualifications,[p.id]:e.target.value}})}><option value="">Уточнить</option>{Object.entries(qualifications).map(([key,label])=><option key={key} value={key}>{label}</option>)}</Select></Field>)}
      </details>
      <p>Каждое сохранение создаёт версию. Предыдущая остаётся в истории. Открытую версию можно отменить, закрытую неделю изменить нельзя.</p>
      <p role="status" aria-live="polite">{error||status}</p>
      <button className="button primary" type="submit">Сохранить все настройки</button>
      {data.byDay[day]?.exact&&<button type="button" className="button secondary" onClick={()=>{requestId.current=null;save('undo');}}>Восстановить предыдущие настройки</button>}
      <details><summary>История версий</summary>{data.history.map(h=><p key={h.id}>Действует с {h.day} · {new Date(h.created_at).toLocaleString('ru-RU')}</p>)}</details>
    </fieldset>}
    {error&&!data&&<button type="button" className="button secondary" onClick={()=>load()}>Повторить загрузку</button>}
  </form></Dialog>;
}
