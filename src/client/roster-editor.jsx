import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Check,ChevronDown,Copy,Search,X} from 'lucide-react';
import {areas,dayDelta,titleDay,validDay} from '../shared.js';
import {branchLabel} from '../collections.js';
import {employeeHue,isKitchenDuration,shiftCapacity} from '../schedule-rules.js';
import {Dialog,FormError,api} from './ui.jsx';
import {bookingFor,rosterSeats,slotLabel} from './roster-slots.js';

function RosterCopy({entry,board,people,selected,apply,seats}){
  const [offset,setOffset]=useState(-1),[result,setResult]=useState(null),[retry,setRetry]=useState(0);
  const day=dayDelta(board.day,offset);
  useEffect(()=>{
    let current=true;
    api('schedule?'+new URLSearchParams({branch:board.branch,day,model:'duration',view:'roster',shift:entry.shift,area:entry.area}))
      .then(({members})=>{if(current)setResult({day,members});})
      .catch(e=>{if(current)setResult({day,error:e.message});});
    return ()=>{current=false;};
  },[board.branch,day,entry.area,entry.shift,retry]);
  const ready=result?.day===day,additions=[],skipped=[];
  const members=ready?(result.members||[]):[];
  for(const member of members){
    if(selected.has(member.id))continue;
    const person=people.get(member.id);
    if(person&&!person.blocked)additions.push(person);
    else skipped.push(member);
  }
  const combined=new Set(selected);
  const fits=additions.every(person=>{
    if(!seats.canAdd(combined,person.id))return false;
    combined.add(person.id);return true;
  });
  const available=additions.filter(person=>seats.canAdd(selected,person.id));
  return <div className="roster-copy-panel">
    <div className="roster-copy-days" role="group" aria-label="Из какого дня взять состав">
      {[[-1,'Днём раньше'],[-7,'Неделей раньше']].map(([value,label])=>{
        const date=dayDelta(board.day,value);
        return <button type="button" key={value} disabled={!validDay(date)} aria-pressed={offset===value} onClick={()=>setOffset(value)}>
          {label}<small>{titleDay(date,{day:'numeric',month:'long'})}</small></button>;
      })}
    </div>
    <div aria-live="polite">
      {!ready?<p>Загружаем состав…</p>:result.error?<><FormError message={result.error}/><button type="button" className="text-button" onClick={()=>{setResult(null);setRetry(n=>n+1);}}>Повторить</button></>
        :!result.members.length?<p>В этой смене никто не был назначен.</p>:<>
          {additions.length?(!available.length?<p>Все места заняты. Освободите место в составе.</p>:fits?<><p>{additions.map(person=>person.name).join(', ')}</p>
            <button type="button" className="roster-add" onClick={()=>apply(additions)}>Добавить в состав · {additions.length}</button></>:
            <><p>Выберите, кого добавить на свободные места.</p><div className="roster-copy-people">{available.map(person=>
              <button type="button" className="roster-add" key={person.id} onClick={()=>apply([person],false)}>{person.name}</button>)}</div></>)
            :<p>{skipped.length?'Нет сотрудников для добавления.':'Все сотрудники этой смены уже выбраны.'}</p>}
          {skipped.length>0&&<p className="roster-copy-skip">Заняты или недоступны · {skipped.map(person=>person.name).join(', ')}</p>}
        </>}
    </div>
  </div>;
}

export default function RosterEditor({entry,board,locations,close,saved,reload,personId}){
  const original=useMemo(()=>new Set(entry.members.map(person=>person.id)),[entry]);
  const [query,setQuery]=useState('');
  const [copy,setCopy]=useState(false),[note,setNote]=useState(''),[discard,setDiscard]=useState(false);
  const [error,setError]=useState(''),[stale,setStale]=useState(false),[busy,setBusy]=useState(false);
  const lock=useRef(false),stay=useRef(null);
  const shift=slotLabel(entry.area,entry.shift),kitchen=entry.area==='kitchen';
  const seats=useMemo(()=>rosterSeats(board,entry),[board,entry]);
  const people=useMemo(()=>{
    const rows=new Map();
    if(!entry.legacy){
      for(const person of board.candidates){
        if(person.area!=='all'&&person.area!==entry.area&&!(entry.area==='kitchen'&&person.area==='service'))continue;
        const {blocked,transfer}=bookingFor(person,board,entry);
        const detail=blocked?'Занят · '+branchLabel(blocked.branch,locations)+' · '+areas[blocked.area]:
          transfer.length?'Сейчас · '+transfer.map(item=>slotLabel(item.area,item.shift).name).join(' и '):person.role;
        rows.set(person.id,{...person,blocked:Boolean(blocked),transfer,detail});
      }
    }
    for(const person of entry.members){
      if(!rows.has(person.id))rows.set(person.id,{...person,blocked:!entry.legacy,transfer:[],
        detail:entry.legacy?'Назначение из прежнего графика':'Недоступен для этой смены. Снимите назначение.'});
    }
    return rows;
  },[board,entry,locations]);
  const [selected,setSelected]=useState(()=>{
    const next=new Set(original),person=people.get(personId);
    if(kitchen&&!entry.legacy&&person&&!person.blocked&&seats.canAdd(next,person.id))next.add(person.id);
    return next;
  });
  const dirty=selected.size!==original.size||[...selected].some(id=>!original.has(id));
  const used=seats.used(selected),full=used>=shiftCapacity;
  const invalid=!entry.legacy&&(selected.size>shiftCapacity||[...selected].some(id=>people.get(id)?.blocked));
  const moves=[...selected].map(id=>people.get(id)).filter(person=>person?.transfer?.length);
  const term=query.trim().toLocaleLowerCase('ru');
  const matches=[...people.values()].filter(p=>(p.name+' '+(p.role||'')).toLocaleLowerCase('ru').includes(term));
  const rank=person=>person.id===personId?-1:original.has(person.id)?0:person.blocked?2:1;
  matches.sort((a,b)=>rank(a)-rank(b));
  useEffect(()=>{if(discard)stay.current?.focus();},[discard]);
  useEffect(()=>{
    if(!dirty)return;
    function protect(event){event.preventDefault();event.returnValue='';}
    window.addEventListener('beforeunload',protect);
    return ()=>window.removeEventListener('beforeunload',protect);
  },[dirty]);
  function onClose(){
    if(lock.current)return;
    if(dirty)setDiscard(true);
    else close();
  }
  function toggle(id){
    setSelected(current=>{
      const next=new Set(current);
      if(next.has(id))next.delete(id);
      else if(!people.get(id)?.blocked&&seats.canAdd(next,id))next.add(id);
      return next;
    });
    setNote('');setDiscard(false);
  }
  function apply(additions,finish=true){
    setSelected(current=>{
      const next=new Set(current);
      for(const person of additions){
        if(person.blocked||!seats.canAdd(next,person.id))return current;
        next.add(person.id);
      }
      return next;
    });
    if(finish)setCopy(false);
    setQuery('');setDiscard(false);setNote('Добавлено в состав · '+additions.length);
  }
  async function submit(event){
    event.preventDefault();
    if(lock.current||stale||!dirty||invalid||discard)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const payload={branch:board.branch,day:board.day,shift:entry.shift,area:entry.area,version:entry.version,members:[...selected]};
      if(entry.legacy)payload.legacyRemove=true;
      const sources=moves.flatMap(person=>person.transfer);
      if(sources.some(item=>!isKitchenDuration(item.shift)))payload.legacyVersions=board.legacyVersions;
      const other=sources.find(item=>isKitchenDuration(item.shift));
      if(other)payload.fromDurationVersion=board.shifts.find(row=>row.area===entry.area&&row.shift===other.shift).version;
      await api('schedule/save',payload);
      saved();
    }catch(e){setError(e.message);setStale(e.status===409||e.status===403);}
    finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title={areas[entry.area]+' · '+shift.label} onClose={onClose}>
    <form className="form roster-editor" onSubmit={submit}>
      <p className="roster-context">{branchLabel(board.branch,locations)} · {titleDay(board.day,{day:'numeric',month:'long'})}{shift.detail?' · '+shift.detail:''}</p>
      <section className="roster-selected" aria-label="Текущий выбор">
        <div className="roster-count"><strong>Состав смены</strong><span aria-live="polite">{kitchen?'На кухне · ':''}{used} из {shiftCapacity}</span></div>
        {selected.size>0&&<div className="roster-picked">{[...selected].map(id=>{
          const name=people.get(id).name;
          return <button type="button" key={id} className="roster-chip" style={{'--employee-hue':employeeHue(id)}}
            aria-label={'Убрать из смены · '+name} disabled={busy||stale} onClick={()=>toggle(id)}>{name}<X size={13} aria-hidden="true"/></button>;
        })}</div>}
        {entry.legacy?<p>Здесь можно снять прежнее назначение. Чтобы уточнить длительность, выберите сотрудника в строке целой смены или половинки.</p>:
          kitchen?<p>{full?'Все места кухни заняты. Можно изменить длительность у уже назначенного сотрудника.':'Всего на кухне в этот день может быть до четырёх человек.'}</p>:
          <p>{full?'Смена заполнена. Чтобы добавить коллегу, снимите одно назначение.':'Отметьте сотрудников в списке ниже. Можно выбрать до четырёх.'}</p>}
        {moves.length>0&&<div className="roster-transfer" role="status"><strong>После сохранения</strong>
          <ul>{moves.map(person=><li key={person.id}>{person.name} · {person.transfer.map(item=>slotLabel(item.area,item.shift).name).join(' и ')} → {shift.label}</li>)}</ul></div>}
      </section>
      {!entry.legacy&&validDay(dayDelta(board.day,-1))&&<div className="roster-copy">
        <button type="button" className="roster-copy-toggle" aria-expanded={copy} disabled={busy||stale} onClick={()=>{setCopy(v=>!v);setNote('');}}>
          <Copy size={16} aria-hidden="true"/>Взять состав из другой даты<ChevronDown size={16} aria-hidden="true"/></button>
        {copy&&!busy&&!stale&&<RosterCopy entry={entry} board={board} people={people} selected={selected} apply={apply} seats={seats}/>}
      </div>}
      <div className="roster-search"><Search size={17} aria-hidden="true"/><input type="search" value={query} onChange={e=>setQuery(e.target.value)}
        placeholder="Имя или должность" aria-label="Найти сотрудника"/></div>
      <fieldset className="roster-options" disabled={busy||stale}><legend>Сотрудники</legend>
        {matches.map(person=>{
          const checked=selected.has(person.id),disabled=!checked&&(person.blocked||!seats.canAdd(selected,person.id));
          return <label key={person.id} data-checked={checked||undefined} data-blocked={disabled||undefined}>
            <input type="checkbox" checked={checked} disabled={disabled} onChange={()=>toggle(person.id)}/>
            <span className="roster-swatch" style={{'--employee-hue':employeeHue(person.id)}} aria-hidden="true"/>
            <span><strong>{person.name}</strong><small>{person.detail}</small></span></label>;
        })}
        {!matches.length&&<p className="muted">{term?'Совпадений нет.':'Пока нет подтверждённых сотрудников этого направления.'}</p>}
      </fieldset>
      <FormError message={error}/>
      <div className="roster-footer">
        {discard?<><span>Выйти без сохранения?</span><div className="roster-confirm">
          <button type="button" className="button secondary" ref={stay} onClick={()=>setDiscard(false)}>Продолжить</button>
          <button type="button" className="text-button" onClick={close}>Выйти</button></div></>
          :<><span role="status">{note||(dirty?'Есть изменения':'')}</span>
            {stale?<button type="button" className="button secondary" onClick={reload}>Обновить график</button>
              :<button type="submit" className="button primary" disabled={busy||!dirty||invalid}><Check size={17} aria-hidden="true"/>{busy?'Сохраняем…':'Сохранить состав'}</button>}</>}
      </div>
    </form>
  </Dialog>;
}
