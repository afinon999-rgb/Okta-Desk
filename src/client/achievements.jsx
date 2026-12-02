import {DateInput} from './date-input.jsx';
import React,{useEffect,useState} from 'react';
import {Award,BookOpen,CalendarDays,Check,ChefHat,ChevronDown,Compass,GraduationCap,Handshake,ListChecks,Medal,Pencil,Plus,ReceiptText,Spade,TrendingUp} from 'lucide-react';
import {meritNames,pokerTracks,supervises,workTracks} from '../achievement-rules.js';
import {plural} from '../shared.js';
import {api,Dialog,Field,Select,FormError,SaveButton,useSubmit} from './ui.jsx';
import {pollWhileVisible,refreshRequests,shareSnapshot} from './refresh.js';
const icons={mentor:GraduationCap,quality:ChefHat,teamwork:Handshake,initiative:Compass};
const workIcons={tasks:ListChecks,invoices:ReceiptText,training:BookOpen,wins:Spade,growth:TrendingUp};
const dateFormat=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:'Europe/Moscow'});
function DateLabel({value}){
  const date=new Date(typeof value==='string'?value+'T12:00:00Z':value);
  return <time dateTime={typeof value==='string'?value:date.toISOString()}>{dateFormat.format(date)}</time>;
}
function AchievementTracks({entries,tracks,title,children}){
  return <section className="panel achievement-work" aria-label={title}>
    <h2>{title}</h2>
    <p className="work-intro">{children}</p>
    <div className="work-tracks">{entries.map(({kind,count,level})=>{
      const track=tracks[kind],Icon=workIcons[kind];
      if(!track||!Icon)return null;
      const next=track.levels[level],earned=track.levels[level-1];
      const finish=next?.[0]??track.levels.at(-1)[0];
      return <details key={kind} className="work-track">
        <summary>
          <span className="work-heading"><Icon size={21}/><strong>{track.title}</strong><ChevronDown className="work-chevron" size={17}/></span>
          <span className="work-status">{earned?'Уровень '+level+' · '+earned[1]:'К первому уровню'}</span>
          <progress max={finish} value={Math.min(count,finish)} aria-label={track.title}/>
          <span className="work-total">{next?count+' из '+finish+' · '+next[1]:count+' '+plural(count,track.units)+' · Все уровни пройдены'}</span>
        </summary>
        <p>{track.description}</p>
        <ol aria-label={'Уровни · '+track.title}>{track.levels.map(([target,title],index)=>
          <li key={target}><span>{index<level?<Check size={16} aria-label="Достигнут"/>:index+1}</span><strong>{title}</strong><small>{target} {plural(target,track.units)}</small></li>
        )}</ol>
      </details>;
    })}</div>
  </section>;
}
function MeritForm({record,remaining,close,saved}){
  const [badge,setBadge]=useState(remaining[0]),[reason,setReason]=useState('');
  const {submit,error,busy}=useSubmit(()=>api('achievements/award',{member:record.id,badge,reason}),saved);
  return <Dialog title="Наградить сотрудника" onClose={()=>{if(!busy)close();}}>
    <form className="form" onSubmit={submit}>
      <p className="achievement-recipient">{record.name}</p>
      <Field label="Награда"><Select value={badge} onChange={e=>setBadge(e.target.value)}>{remaining.map(key=><option key={key} value={key}>{meritNames[key]}</option>)}</Select></Field>
      <Field label="За какую заслугу"><textarea required maxLength={400} rows={3} value={reason} onChange={e=>setReason(e.target.value)} placeholder="Например, помог освоиться новым бариста"/></Field>
      <FormError message={error}/><SaveButton busy={busy}>Вручить награду</SaveButton>
    </form>
  </Dialog>;
}
function EmploymentForm({record,close,saved}){
  const [day,setDay]=useState(record.start||'');
  const {submit,busy,error}=useSubmit(()=>api('achievements/start',{member:record.id,day,previous:record.start}),saved);
  return <Dialog title="Начало работы" onClose={()=>{if(!busy)close();}}>
    <form className="form" onSubmit={submit}>
      <p className="achievement-recipient">{record.name}</p>
      <DateInput label="Первый рабочий день" required min="1000-01-01" value={day} max={record.today} onChange={setDay}/>
      <FormError message={error}/><SaveButton busy={busy}>Сохранить дату</SaveButton>
    </form>
  </Dialog>;
}
function AchievementRecord({id}){
  const [record,setRecord]=useState(null),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  const [dialog,setDialog]=useState(''),[notice,setNotice]=useState('');
  useEffect(()=>{
    const reads=refreshRequests();
    setError('');
    const load=()=>reads.run(async current=>{
      try{
        const response=await api('achievements?member='+encodeURIComponent(id));
        if(current()){setRecord(previous=>shareSnapshot(previous,response));setError('');}
      }catch(e){if(current()){setRecord(null);setError(e.message);}}
    },true);
    const stop=pollWhileVisible(60000,load,reads.invalidate);
    return ()=>{stop();reads.invalidate();};
  },[id,revision]);
  function saved(message){
    setDialog('');setNotice(message);setRevision(n=>n+1);
  }
  if(error)return <div className="achievement-error"><FormError message={error}/><button className="button secondary" onClick={()=>setRevision(n=>n+1)}>Повторить</button></div>;
  if(!record)return <p className="muted" role="status">Загружаем достижения…</p>;
  const remaining=Object.keys(meritNames).filter(key=>!record.awards.some(item=>item.badge===key));
  return <>
    {notice&&<p role="status" className="achievement-notice"><Check size={16}/>{notice}</p>}
    {record.work&&<AchievementTracks title="Рабочие достижения" tracks={workTracks} entries={record.work}>
      Прогресс обновляется по сохранённым отметкам и публикациям. При отмене или удалении результата он пересчитывается.
    </AchievementTracks>}
    <div className="achievement-grid">
      <section className="panel achievement-panel">
        <header><div><Award size={20}/><h2>За заслуги</h2></div>
          {record.can_award&&remaining.length>0&&<button className="text-button" onClick={()=>setDialog('award')}><Plus size={16}/>Наградить</button>}
        </header>
        {record.awards.length===0?<p className="achievement-empty">Здесь появятся награды за конкретные заслуги в работе.</p>:
          <ul className="merit-list">{record.awards.map(item=>{
            const Icon=icons[item.badge]||Award;
            return <li key={item.badge}><span className="award-emblem"><Icon size={23}/></span>
              <div><h3>{meritNames[item.badge]}</h3><p>{item.reason}</p><small>{item.awarded_by_name} · <DateLabel value={item.awarded_at}/></small></div>
            </li>;
          })}</ul>}
      </section>
      <section className="panel achievement-panel">
        <header><div><CalendarDays size={20}/><h2>За стаж</h2></div>
          {record.can_set_start&&<button className="text-button" onClick={()=>setDialog('start')}><Pencil size={15}/>{record.start?'Изменить дату':'Указать дату'}</button>}
        </header>
        {record.start?<><p className="achievement-since">В команде с <DateLabel value={record.start}/></p>
          {record.tenure.length>0&&<ul className="tenure-list">{record.tenure.map(level=><li key={level.months}><Medal size={19}/><strong>{level.title}</strong><DateLabel value={level.day}/></li>)}</ul>}
          {record.next&&<div className="tenure-next"><span>Следующая награда</span><strong>{record.next.title}</strong><DateLabel value={record.next.day}/></div>}
        </>:<p className="achievement-empty">Награды за стаж появятся, когда руководитель укажет первый рабочий день.</p>}
      </section>
    </div>
    {record.poker&&<AchievementTracks title="Покер с коллегами" tracks={pokerTracks} entries={record.poker.tracks}>
      Чистый результат за столами с начала учёта — {record.poker.net>0?'+':''}{record.poker.net.toLocaleString('ru-RU')} {plural(Math.abs(record.poker.net),['фишка','фишки','фишек'])}.
      {' '}Учитываются живые раздачи, завершённые после появления этих достижений. Ежедневные 1500 фишек и тренировки в расчёт не входят.
    </AchievementTracks>}
    {dialog==='award'&&<MeritForm record={record} remaining={remaining} close={()=>setDialog('')} saved={()=>saved('Награда вручена')}/>}
    {dialog==='start'&&<EmploymentForm record={record} close={()=>setDialog('')} saved={()=>saved('Дата начала работы сохранена')}/>}
  </>;
}
export default function Achievements({data}){
  const [selected,setSelected]=useState(data.viewer.id);
  const team=data.members.filter(person=>person.id!==data.viewer.id&&supervises(data.viewer,person));
  const id=team.some(person=>person.id===selected)?selected:data.viewer.id;
  return <div className="achievements">
    {team.length>0&&<div className="achievement-picker"><Field label="Чьи достижения"><Select value={id} onChange={e=>setSelected(e.target.value)}>
      <option value={data.viewer.id}>Мои достижения</option>
      {team.map(person=><option key={person.id} value={person.id}>{person.name} · {person.role_label}</option>)}
    </Select></Field></div>}
    <AchievementRecord key={id} id={id}/>
  </div>;
}
