import React,{useEffect,useRef,useState} from 'react';
import {Plus} from 'lucide-react';
import {titleDay} from '../shared.js';
import {api,Dialog,Field,FormError,SaveButton,Select,useSubmit} from './ui.jsx';

const roleLabels={waiter:'Официант',barista:'Бариста'};
const shortDate=day=>titleDay(day,{day:'numeric',month:'short'});
function duration(minutes){
  const hours=Math.floor(minutes/60),rest=minutes%60;
  return [hours&&hours+' ч',rest&&rest+' мин'].filter(Boolean).join(' ')||'0 ч';
}

function EditHours({area,dates,day,initial,result,close,saved}){
  const initialMember=initial?.member_id||result.people[0]?.id||'';
  const [member,setMember]=useState(initialMember),[date,setDate]=useState(initial?.day||day);
  const find=(member,day)=>result.items.find(item=>item.member_id===member&&item.day===day);
  const initialMinutes=find(member,date)?.minutes||0;
  const [hours,setHours]=useState(String(Math.floor(initialMinutes/60))),[minutes,setMinutes]=useState(String(initialMinutes%60));
  const [role,setRole]=useState(find(member,date)?.shift_role||'');
  const write=useRef(null);
  function choose(member,day){
    const entry=find(member,day),total=entry?.minutes||0;
    setRole(entry?.shift_role||'');
    setMember(member);setDate(day);setHours(String(Math.floor(total/60)));setMinutes(String(total%60));
  }
  const total=Number(hours)*60+Number(minutes);
  const existing=find(member,date),roleRequired=area==='bar'&&total>0&&(!existing?.minutes||Boolean(existing.shift_role));
  const {busy,error,submit}=useSubmit(()=>{
    const fields={area,day:date,member_id:member,minutes:total,version:find(member,date)?.version||0,...area==='bar'&&{shift_role:total>0?role:''}};
    const key=JSON.stringify(fields);
    if(write.current?.key!==key)write.current={key,id:crypto.randomUUID()};
    return api('schedule/extra-hours',{...fields,write_id:write.current.id});
  },saved);
  return <Dialog title="Дополнительные часы" onClose={()=>{if(!busy)close();}}>
    <form className="form schedule-extra-hours-editor" onSubmit={submit}>
      <Field label="Сотрудник"><Select value={member} disabled={busy} onChange={event=>choose(event.target.value,date)}>
        {result.people.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
      </Select></Field>
      <Field label="Дата"><Select value={date} disabled={busy} onChange={event=>choose(member,event.target.value)}>
        {dates.map(day=><option key={day} value={day}>{titleDay(day)}</option>)}
      </Select></Field>
      {area==='bar'&&<Field label="Роль на смене"><Select value={role} required={roleRequired} disabled={busy} onChange={event=>setRole(event.target.value)}>
        <option value="">Выберите роль</option><option value="waiter">Официант</option><option value="barista">Бариста</option>
      </Select></Field>}
      {existing?.minutes>0&&<p role="note">Сохранение заменит дополнительные часы за этот день. Сейчас {duration(existing.minutes)}{area==='bar'?' · '+(roleLabels[existing.shift_role]||'Роль не указана'):''}.</p>}
      <div className="form-grid">
        <Field label="Часы"><input type="number" inputMode="numeric" min="0" max="24" step="1" value={hours} disabled={busy} onChange={event=>setHours(event.target.value)} required/></Field>
        <Field label="Минуты"><input type="number" inputMode="numeric" min="0" max="59" step="1" value={minutes} disabled={busy} onChange={event=>setMinutes(event.target.value)} required/></Field>
      </div>
      <FormError message={error}/><SaveButton busy={busy} disabled={!member||total>1440||(roleRequired&&!role)}>Сохранить часы</SaveButton>
    </form>
  </Dialog>;
}

export default function ScheduleExtraHours({area,day,dates}){
  const [result,setResult]=useState(null),[error,setError]=useState(''),[edit,setEdit]=useState(null),[refresh,setRefresh]=useState(0);
  const first=dates[0],last=dates.at(-1);
  useEffect(()=>{
    const controller=new AbortController();
    setError('');
    api('schedule/extra-hours?'+new URLSearchParams({area,day:first}),undefined,controller.signal).then(data=>{if(!controller.signal.aborted)setResult(data);})
      .catch(error=>{if(!controller.signal.aborted)setError(error.message);});
    return ()=>controller.abort();
  },[area,first,refresh]);
  function saved(){setEdit(null);setRefresh(n=>n+1);}
  const people=new Map();
  for(const entry of result?.items||[]){
    if(!entry.minutes)continue;
    if(!people.has(entry.member_id))people.set(entry.member_id,{id:entry.member_id,name:entry.name,total:0,days:[]});
    const person=people.get(entry.member_id);
    person.total+=entry.minutes;
    person.days.push(entry);
  }
  return <section className="panel schedule-extra-hours" aria-label="Дополнительные часы">
    <header className="section-heading"><div><h3>Дополнительные часы</h3><small>{shortDate(first)} – {shortDate(last)}</small></div>
      {result?.manage&&result.people.length>0&&<button type="button" className="button secondary" onClick={()=>setEdit({})}><Plus size={16}/>Добавить часы</button>}
    </header>
    {error&&<><FormError message={error}/><button type="button" className="text-button" onClick={()=>setRefresh(n=>n+1)}>Повторить</button></>}
    {result&&people.size===0&&<p className="muted">За эту неделю допчасов нет.</p>}
    {[...people.values()].map(person=><details key={person.id}>
      <summary><strong>{person.name} · {duration(person.total)}</strong></summary>
      <ul>{person.days.map(entry=><li key={entry.day}>{shortDate(entry.day)} · {duration(entry.minutes)}{area==='bar'?' · '+(roleLabels[entry.shift_role]||'Роль не указана'):''}
        {result?.manage&&result.people.some(candidate=>candidate.id===entry.member_id)&&<button type="button" className="text-button" onClick={()=>setEdit(entry)}>Изменить</button>}
      </li>)}</ul>
    </details>)}
    {edit&&<EditHours area={area} dates={dates} day={day} initial={edit} result={result} close={()=>setEdit(null)} saved={saved}/>}
  </section>;
}
