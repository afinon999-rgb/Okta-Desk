import {DateInput} from './date-input.jsx';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {ChefHat,ChevronLeft,ChevronRight,Coffee,ExternalLink,MapPin,RefreshCw} from 'lucide-react';
import {areas,dayDelta,titleDay} from '../shared.js';
import {canDo} from '../roles.js';
import {employeeHue,isUnpaidMorningHalf,unpaidShiftLabel} from '../schedule-rules.js';
import {FormError,IconButton,Select,api} from './ui.jsx';
import {gotoSchedule} from './navigation.js';
import {isDeskAndroid} from './android-notice-setup.jsx';
import {departmentBranches,publishedPeople,schedulePointLabel,scheduleRoute,scheduleSelection,unassignedKitchenCells} from './schedule-publication.js';

function WeekPicker({day,today,dates,choose,min='2000-01-01',max='2099-12-31'}){
  const first=dates[0],last=dates.at(-1);
  const range=titleDay(first,{day:'numeric',...(first.slice(0,7)!==last.slice(0,7)&&{month:'short'})})
    +' – '+titleDay(last,{day:'numeric',month:'short',year:'numeric'});
  function stepWeek(n){
    const next=dayDelta(day,n);
    choose(next<min?min:next>max?max:next);
  }
  return <div className="schedule-week-toolbar">
    <IconButton icon={ChevronLeft} label="Предыдущая неделя" disabled={first<=min} onClick={()=>stepWeek(-7)}/>
    <div className="schedule-date-choice"><DateInput aria-label="Дата графика" min={min} max={max} value={day} onChange={date=>{if(date)choose(date);}}/>
      <small>{range}</small></div>
    <IconButton icon={ChevronRight} label="Следующая неделя" disabled={last>=max} onClick={()=>stepWeek(7)}/>
    <button className="text-button schedule-today" type="button" onClick={()=>choose(today)} disabled={today===day||today<min||today>max}>Сегодня</button>
  </div>;
}

function useScrollToDay(activeDay,first){
  const scroll=useRef(null);
  useEffect(()=>{
    const box=scroll.current;
    if(!box)return;
    const key=box.querySelector('thead th'),date=box.querySelector('thead th[data-selected]');
    if(key&&date)box.scrollLeft=Math.max(0,date.offsetLeft-key.offsetWidth);
  },[activeDay,first]);
  return scroll;
}

function WeekHeader({dates,activeDay,today}){
  return <thead><tr><th scope="col">Сотрудник</th>{dates.map(day=>
    <th key={day} scope="col" data-selected={day===activeDay||undefined}>
      <time dateTime={day} aria-label={titleDay(day)} aria-current={day===today?'date':undefined}>
        <span>{titleDay(day,{weekday:'short'})}</span><strong>{Number(day.slice(-2))}</strong>
      </time></th>)}</tr></thead>;
}

const importedAt=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
function PublishedTable({rows,week,today,area,branch,label}){
  const people=useMemo(()=>publishedPeople(rows,branch,area,week.dates),[rows,branch,area,week.dates]);
  const unpaidDays=useMemo(()=>new Set(area==='kitchen'?week.dates.filter(day=>
    people.some(([,cells])=>isUnpaidMorningHalf(cells.get(day)))):[]),[area,people,week.dates]);
  const hasUnpaid=unpaidDays.size>0;
  const width=Math.min(36.5,8+week.dates.length*4.1)+unpaidDays.size*3;
  const scroll=useScrollToDay(week.day,week.dates[0]);
  return <section className="schedule-point-table">
    <h3>{label}</h3>
    {hasUnpaid&&<p className="schedule-mark-key"><strong>½ У</strong> — половина утренней смены</p>}
    <div className="schedule-sheet" role="region" aria-label={areas[area]+' · '+label} tabIndex={0} ref={scroll}>
      <table className={'schedule-table schedule-published'+(hasUnpaid?' has-pay-note':'')} style={{minWidth:width+'rem'}}>
        <caption className="sr-only">{areas[area]} · {label}</caption>
        {hasUnpaid&&<colgroup><col/>{week.dates.map(day=><col key={day} className={unpaidDays.has(day)?'schedule-note-column':undefined}/>)}</colgroup>}
        <WeekHeader dates={week.dates} activeDay={week.day} today={today}/>
        <tbody>{people.map(([name,cells,line])=><tr key={name+(line?'#'+line:'')} style={{'--employee-hue':employeeHue(name)}}>
          <th scope="row"><span className="roster-chip">{name}</span>{line&&<small className="schedule-line">Строка {line}</small>}</th>
          {week.dates.map(date=>{
            const code=cells.get(date);
            if(unpaidDays.has(date)&&isUnpaidMorningHalf(code))return <td key={date}>
              <span className="roster-mark" aria-hidden="true">½ У</span>
              <span className="sr-only">Половина утренней смены. </span><small className="roster-pay-note">{unpaidShiftLabel}</small>
            </td>;
            return <td key={date}>{code?<span className="roster-mark">{code}</span>:
              <span className="roster-off" aria-label="Нет отметки">—</span>}</td>;
          })}</tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function KitchenColorNotice({rows,dates}){
  const cells=useMemo(()=>unassignedKitchenCells(rows,dates),[rows,dates]);
  if(!cells.length)return null;
  const [first,...rest]=cells;
  const reference=cell=><>Строка {cell.line} · <time dateTime={cell.day}>{titleDay(cell.day,{day:'numeric',month:'long'})}</time></>;
  return <aside className="schedule-color-notice" aria-label="Смены без точки">
    <h3>Смены без точки</h3>
    <p>На листе «Кухня» укажите цвет текста отметки, чтобы назначить точку.</p>
    <div className="schedule-color-reference">{reference(first)}</div>
    {rest.length>0&&<details><summary>Остальные ячейки ({rest.length})</summary>
      <ul>{rest.map(cell=><li key={cell.day+'/'+cell.line}>{reference(cell)}</li>)}</ul>
    </details>}
    <ul className="schedule-color-legend" aria-label="Цвет текста для каждой точки">
      <li>40 лет Октября — красный</li><li>Кирова — фиолетовый</li>
      <li>Ессентуки — синий</li><li>Заготовочный цех — коричневый</li>
    </ul>
  </aside>;
}

function PublishedSheets({area,branch,day,today,locations,sheetUrl,manageKitchen}){
  const path='schedule/published?'+new URLSearchParams({sheet:area,day});
  const [response,setResponse]=useState(null),[error,setError]=useState(null);
  const [generation,setGeneration]=useState(0),[sync,setSync]=useState('');
  const observed=useRef('');
  const refresh=useRef(null),[startedReading,setStartedReading]=useState(false);
  useEffect(()=>{
    let current=true;
    api(path).then(data=>{if(current){observed.current=data.week.min+'/'+(data.publication?.revision||0);setResponse({path,data});setError(null);}})
      .catch(e=>{if(current){if([401,403,409].includes(e.status))setResponse(null);setError({path,message:e.message});}})
      .finally(()=>{if(current)setStartedReading(true);});
    return ()=>{current=false;};
  },[path,generation]);

  useEffect(()=>{
    if(!startedReading)return;
    let alive=true,pending=false,timer,started=0;
    const period=5*60*1000;
    function schedule(delay){clearTimeout(timer);if(alive&&!document.hidden)timer=setTimeout(check,delay);}
    async function check(force=false){
      if(!alive||pending||document.hidden)return;
      pending=true;
      if(!started)started=Date.now();
      let next=period;
      try{
        const checked=await api('schedule/check',{});
        if(!alive)return;
        setSync(checked.status);
        const latest=checked.day+'/'+checked.revision;
        if(force||latest!==observed.current){observed.current=latest;setGeneration(n=>n+1);}
        if(checked.status==='checking'&&Date.now()-started<30000)next=2000;
      }catch(e){
        if(alive){if([401,403,409].includes(e.status))setResponse(null);setSync('unavailable');}
      }
      finally{pending=false;if(next===period)started=0;schedule(next);}
    }
    function show(){clearTimeout(timer);if(!document.hidden)check();}
    refresh.current=()=>check(true);
    show();document.addEventListener('visibilitychange',show);
    return ()=>{alive=false;clearTimeout(timer);refresh.current=null;document.removeEventListener('visibilitychange',show);};
  },[startedReading]);

  const result=response?.path===path?response.data:null;
  const {week,rows=[],publication}=result||{};
  const known=departmentBranches[area];
  const withRows=useMemo(()=>new Set(rows.map(row=>row.branch)),[rows]);
  const points=['all',...known.filter(id=>id!=='kitchen_unassigned'||withRows.has(id)||id===branch),
    ...locations.map(place=>place.id).filter(id=>!known.includes(id))];
  if(branch==='pyatigorsk')points.splice(1,0,branch);
  const connected=branch==='all'||branch==='pyatigorsk'||known.includes(branch);
  const visible=known.filter(id=>withRows.has(id)&&(branch==='all'||id===branch||
    (branch==='pyatigorsk'&&(id==='kirova'||id==='oktyabrya'))));
  function chooseArea(next){
    if(next===area)return;
    const keep=branch==='all'||departmentBranches[next].includes(branch)||locations.some(place=>place.id===branch);
    gotoSchedule(scheduleRoute(next,keep?branch:'all'),day);
  }
  const scopedError=error?.path===path?error.message:'';
  return <>
    <div className="schedule-filters">
      <div className="schedule-segments" role="group" aria-label="Направление графика">
        {[[ChefHat,'kitchen'],[Coffee,'bar']].map(([Icon,id])=><button key={id} type="button" aria-pressed={area===id}
          onClick={()=>chooseArea(id)}><Icon size={17} aria-hidden="true"/>{areas[id]}</button>)}
      </div>
      <label className="schedule-place">
        <MapPin size={17} aria-hidden="true"/><span className="sr-only">Точка для графика</span>
        <Select aria-label="Точка для графика" value={branch} onChange={event=>gotoSchedule(scheduleRoute(area,event.target.value),day)}>
          {points.map(id=><option key={id} value={id}>{schedulePointLabel(id,locations)}</option>)}
        </Select>
      </label>
    </div>
    {connected?<>{week&&<WeekPicker {...week} today={today} choose={date=>gotoSchedule(scheduleRoute(area,branch),date)}/>}
      <div className="schedule-source-row">
        {publication&&<p className="schedule-snapshot">График от <time dateTime={new Date(publication.imported_at).toISOString()}>
          {importedAt.format(new Date(publication.imported_at))} МСК</time></p>}
        {sheetUrl&&<a className="schedule-source" href={sheetUrl} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer">
          <ExternalLink size={16} aria-hidden="true"/>Открыть в Google Таблицах</a>}
        <IconButton icon={RefreshCw} label="Проверить изменения в Google Таблицах" onClick={()=>refresh.current?.()}/>
      </div>
      {sync==='unavailable'&&<p className="schedule-message" role="status">Связь с источником временно недоступна.{publication?' Показан последний сохранённый график.':''}</p>}
      {scopedError&&<FormError message={scopedError}/>}
      {!result&&!scopedError&&<p className="schedule-message" role="status">Загружаем график…</p>}
      {manageKitchen&&area==='kitchen'&&week&&withRows.has('kitchen_unassigned')&&
        <KitchenColorNotice key={week.dates[0]} rows={rows} dates={week.dates}/>}
      {result&&(visible.length?visible.map(id=><PublishedTable key={id} rows={rows} week={week} today={today} area={area}
        branch={id} label={schedulePointLabel(id,locations)}/>):<p className="schedule-message">{publication?'На эту неделю в таблице нет назначений.':'Опубликованный график пока недоступен.'}</p>)}
    </>:<p className="schedule-message" role="status">Для этой точки график из Google Таблиц пока не подключён.</p>}
  </>;
}

export default function StaffSchedule({viewer,route,today}){
  const locations=viewer.locations||[];
  let previous='';
  if(route.id==='local'){
    try{previous=window.localStorage.getItem('okta-schedule-venue/'+(viewer.active_format||'brew')+'/'+viewer.id);}catch{}
  }
  const selection=scheduleSelection(viewer,route.id,locations,previous);
  return <div className="staff-schedule"><PublishedSheets key={viewer.id} {...selection}
    day={route.day||today} today={today} locations={locations} sheetUrl={viewer.schedule_sheet_url}
    manageKitchen={canDo(viewer,'schedule.manage','kitchen')}/></div>;
}
