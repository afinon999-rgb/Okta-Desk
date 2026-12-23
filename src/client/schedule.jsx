import ScheduleSourceLinks from './schedule-source-links.jsx';
import {DriveRefresh} from './drive-refresh.jsx';
import {rosterReviewLabels as reviewLabels} from '../schedule-rules.js';
import {DateInput} from './date-input.jsx';
import React,{memo,useEffect,useMemo,useRef,useState} from 'react';
import {ChefHat,ChevronLeft,ChevronRight,Coffee,GripVertical,MapPin} from 'lucide-react';
import {areas,dayDelta,titleDay} from '../shared.js';
import {canDo,scheduleRecipeArea} from '../roles.js';
import {centeredRosterPeriods,employeeHue,isUnpaidMorningHalf,isUnpaidKitchenShift,kitchenShiftHours,unpaidShiftLabel,weekDates} from '../schedule-rules.js';
import {api,Dialog,FormError,IconButton,Select} from './ui.jsx';
import {apiWithTimeout} from './api.js';
import {gotoSchedule} from './navigation.js';
import {departmentBranches,kitchenColors,publishedPeople,schedulePointLabel,scheduleRoute,scheduleSelection,unassignedKitchenCells} from './schedule-publication.js';
import ScheduleExtraHours from './schedule-extra-hours.jsx';
import {rosterRowKey,useScheduleRowOrder} from './schedule-row-order.js';

function WeekPicker({day,today,dates,choose,period,min='2000-01-01',max='2099-12-31'}){
  const first=dates[0],last=dates.at(-1);
  const range=titleDay(first,{day:'numeric',...(first.slice(0,7)!==last.slice(0,7)&&{month:'short'})})
    +' – '+titleDay(last,{day:'numeric',month:'short',year:'numeric'});
  const days=centeredRosterPeriods[period];
  const step=days?2*days+1:Number(period)*7;
  function stepPeriod(n){
    const next=dayDelta(day,n);
    choose(next<min?min:next>max?max:next);
  }
  return <div className="schedule-week-toolbar">
    <IconButton icon={ChevronLeft} label="Предыдущий период" disabled={first<=min} onClick={()=>stepPeriod(-step)}/>
    <div className="schedule-date-choice"><DateInput aria-label="Дата графика" min={min} max={max} value={day} onChange={date=>{if(date)choose(date);}}/>
      <small>{range}</small></div>
    <IconButton icon={ChevronRight} label="Следующий период" disabled={last>=max} onClick={()=>stepPeriod(step)}/>
    <button className="text-button schedule-today" type="button" onClick={()=>choose(today)} disabled={today===day||today<min||today>max}>Сегодня</button>
  </div>;
}

function useScrollToDay(activeDay,first){
  const scroll=useRef(null);
  useEffect(()=>{
    const box=scroll.current;
    if(!box)return;
    const key=box.querySelector('thead th'),date=box.querySelector('thead th[data-selected]');
    if(!key||!date)return;
    const available=box.clientWidth-key.offsetWidth;
    const left=date.getBoundingClientRect().left-box.getBoundingClientRect().left+box.scrollLeft;
    box.scrollLeft=left-key.offsetWidth-Math.max(0,(available-date.offsetWidth)/2);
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
const PublishedTable=memo(function PublishedTable({rows,week,today,area,branch,label,publication,viewerId}){
  const people=useMemo(()=>publishedPeople(rows,branch,area,week.dates),[rows,branch,area,week.dates]);
  const unpaidDays=useMemo(()=>new Set(area==='kitchen'?week.dates.filter(day=>
    people.some(([,cells])=>isUnpaidKitchenShift(cells.get(day)))):[]),[area,people,week.dates]);
  const hasUnpaid=unpaidDays.size>0;
  const shiftWidth=week.dates.length*4.1+unpaidDays.size*3;
  const scroll=useScrollToDay(week.day,week.dates[0]);
  const order=useScheduleRowOrder(people,'okta-schedule-order/'+viewerId+'/'+area+'/'+branch,scroll);
  return <section className="schedule-point-table">
    <h3>{area==='kitchen'&&kitchenColors[branch]&&<span className="schedule-location-color" style={{backgroundColor:kitchenColors[branch].value}} role="img" aria-label={'Цвет точки: '+kitchenColors[branch].name}/>} {label}</h3>
    {people.some(([,cells])=>[...cells.values()].some(isUnpaidMorningHalf))&&<p className="schedule-mark-key"><strong>½ У</strong> — половина утренней смены</p>}
    <div className="schedule-sheet" role="region" aria-label={areas[area]+' · '+label} tabIndex={0} ref={scroll}>
      <table className={'schedule-table schedule-published'+(hasUnpaid?' has-pay-note':'')} style={{minWidth:'calc(var(--roster-name-width) + '+shiftWidth+'rem)'}}>
        <caption className="sr-only">{areas[area]} · {label}</caption>
        {hasUnpaid&&<colgroup><col/>{week.dates.map(day=><col key={day} className={unpaidDays.has(day)?'schedule-note-column':undefined}/>)}</colgroup>}
        <WeekHeader dates={week.dates} activeDay={week.day} today={today}/>
        <tbody>{order.rows.map(row=>{
          const [name,cells,line]=row,key=rosterRowKey(row);
          const label=<><span className="roster-chip">{name}</span>{line&&<small className="schedule-line">Строка {line}</small>}</>;
          return <tr key={key} style={{'--employee-hue':employeeHue(name)}} data-roster-row={key}
            data-roster-dragging={order.drag?.key===key||undefined} data-roster-drop={order.drag?.target===key||undefined}>
          <th scope="row">{order.rows.length>1?<button type="button" className="roster-row-handle" aria-label={'Переместить '+name+(line?', строка '+line:'')}
            title="Удерживайте и перетащите. С клавиатуры используйте стрелки вверх и вниз."
            onPointerDown={event=>order.start(event,key)} onPointerMove={order.track} onPointerUp={order.finish}
            onPointerCancel={order.cancel} onLostPointerCapture={order.cancel} onContextMenu={event=>event.preventDefault()}
            onKeyDown={event=>order.keyMove(event,key)}><GripVertical size={17} aria-hidden="true"/><span>{label}</span></button>:label}</th>
          {week.dates.map(date=>{
            const code=cells.get(date);
            if(unpaidDays.has(date)&&isUnpaidKitchenShift(code))return <td key={date}>
              <span className="roster-mark" aria-hidden="true">{isUnpaidMorningHalf(code)?'½ У':'1'}</span>
              <span className="sr-only">{isUnpaidMorningHalf(code)?'Половина утренней смены.':'Целая смена.'} </span><small className="roster-hours">{kitchenShiftHours(code)}</small><small className="roster-pay-note">{unpaidShiftLabel}</small>
            </td>;
            return <td key={date}>{code?<><span className="roster-mark">{code}</span>{area==='kitchen'&&kitchenShiftHours(code)&&<small className="roster-hours">{kitchenShiftHours(code)}</small>}</>:
              <span className="roster-off" aria-label={publication&&(date<publication.from||date>=publication.toExclusive)?'Нет данных в сохранённом графике':'Нет отметки'}>—</span>}</td>;
          })}</tr>;})}</tbody>
      </table>
    </div>
  </section>;
});



function ScheduleReview({issues,rows,week,manage,person}){
  const legacy=unassignedKitchenCells(rows,week.dates).filter(cell=>!issues.some(issue=>issue.day===cell.day&&Number(issue.cell.match(/\d+$/)?.[0])===cell.line));
  const items=[...issues,...legacy.map(cell=>{
    const row=rows.find(row=>row.branch==='kitchen_unassigned'&&row.line===cell.line&&row.day===cell.day);
    return {...cell,sheet:'Кухня',name:row?.name,code:row?.code,reason:'missing_color'};
  })].filter(item=>!person||item.name===person);
  return <aside className="schedule-review panel" aria-label="Требует уточнения"><h3>Требует уточнения</h3>
    {items.length?<ul>{items.map(item=><li key={[item.sheet,item.cell||item.line,item.day,item.reason].join('/')}>
      <strong><time dateTime={item.day}>{titleDay(item.day,{day:'numeric',month:'short'})}</time>{item.name&&' · '+item.name}</strong>
      <span>{reviewLabels[item.reason]}{item.code&&' · '+item.code}</span>
      {manage&&<small>{item.sheet} · {item.cell||'Строка '+item.line}</small>}
    </li>)}</ul>:<p>За выбранный период спорных отметок нет.</p>}</aside>;
}

function PublishedSheets({area,branch,day,today,locations,sheetUrl,manageKitchen,viewerId,viewerName,showExtraHours,canRefreshSource,sourceOwner,sourceAllowed,sourceRevision}){
  const [period,setPeriod]=useState('around'),[filter,setFilter]=useState(null);
  const place=scheduleRoute(area,branch),person=filter?.place===place?filter.name:'';
  const known=departmentBranches[area];
  const connected=branch==='all'||branch==='pyatigorsk'||known.includes(branch);
  const path='schedule/published?'+new URLSearchParams({sheet:area,day,...(Object.hasOwn(centeredRosterPeriods,period)?{period}:{weeks:period})});
  const [response,setResponse]=useState(null),[error,setError]=useState(null);
  const [generation,setGeneration]=useState(0),[sync,setSync]=useState('');
  const pending=useRef(false);
  useEffect(()=>{
    if(!connected)return;
    let current=true;
    const request=apiWithTimeout(path);
    setError(null);
    request.result.then(data=>{if(current)setResponse({path,data});})
      .catch(e=>{
        if(!current)return;
        const denied=[401,403,409].includes(e.status);
        if(denied)setResponse(null);
        setError({path,message:e.message,retry:!denied});
      });
    return ()=>{current=false;request.abort();};
  },[path,generation,connected]);

  useEffect(()=>{
    if(sync!=='checking')return;
    let active=true,timer,request;
    async function checkSaved(){
      try{
        request=apiWithTimeout('schedule/check');
        const result=await request.result;
        if(!active)return;
        if(result.status==='checking'){timer=setTimeout(checkSaved,2000);return;}
        setSync(result.status);setGeneration(n=>n+1);
      }catch(e){if(active){if([401,403,409].includes(e.status))setResponse(null);setSync('unavailable');}}
    }
    timer=setTimeout(checkSaved,2000);
    return ()=>{active=false;clearTimeout(timer);request?.abort();};
  },[sync]);

  async function refresh(){
    if(!canRefreshSource){setGeneration(n=>n+1);return;}
    if(pending.current)return;
    pending.current=true;
    setSync('loading');
    try{
      const checked=await apiWithTimeout('schedule/check',{manual:true},120000).result;
      setSync(checked.status);
      setGeneration(n=>n+1);
    }catch(e){
      if([401,403,409].includes(e.status))setResponse(null);
      setSync('unavailable');
    }finally{pending.current=false;}
  }

  const result=response?.path===path?response.data:null;
  const {week,rows=[],publication}=result||{};
  const review=(result?.review||[]).filter(issue=>branch==='all'||(issue.branch?issue.branch===branch:branch!=='yam'&&(area!=='bar'||(branch==='essentuki'?issue.sheet==='Бар Ессы':issue.sheet==='Бар'))));
  const matching=rows.filter(row=>branch==='all'||row.branch===branch||
    branch==='pyatigorsk'&&['kirova','oktyabrya'].includes(row.branch));
  const names=[...new Set([...matching.map(row=>row.name),...review.map(issue=>issue.name).filter(Boolean)])].sort((a,b)=>a.localeCompare(b,'ru'));
  const filtered=useMemo(()=>person?rows.filter(row=>row.name===person):rows,[person,rows]);
  const withRows=new Set(filtered.map(row=>row.branch));
  const points=['all',...known.filter(id=>id!=='kitchen_unassigned'||withRows.has(id)||id===branch),
    ...locations.map(place=>place.id).filter(id=>!known.includes(id))];
  if(branch==='pyatigorsk')points.splice(1,0,branch);
  const visible=known.filter(id=>withRows.has(id)&&(branch==='all'||id===branch||
    (branch==='pyatigorsk'&&(id==='kirova'||id==='oktyabrya'))));
  const assigned=visible.filter(id=>id!=='kitchen_unassigned');
  const needsReview=visible.includes('kitchen_unassigned')||review.some(item=>!person||item.name===person);
  function chooseArea(next){
    if(next===area)return;
    const keep=branch==='all'||departmentBranches[next].includes(branch)||locations.some(place=>place.id===branch);
    gotoSchedule(scheduleRoute(next,keep?branch:'all'),day);
  }
  const scopedError=error?.path===path?error.message:'';
  const extraDay=week?.day||day,extraDates=weekDates(extraDay);
  return <>
    <div className="schedule-filters">
      <div className="schedule-segments" data-swipe-tabs role="group" aria-label="Направление графика">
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
    {connected?<><div className="schedule-view-filters">
      <label>Период<Select value={period} onChange={event=>setPeriod(event.target.value)}><option value="around">2 недели до и после</option><option value="around-week">1 неделя до и после</option><option value="1">Одна неделя</option><option value="2">Две недели</option></Select></label>
      <label>Сотрудник<Select value={person} onChange={event=>setFilter({place,name:event.target.value})}><option value="">Все сотрудники</option>
        {(person&&!names.includes(person)?[person,...names]:names).map(name=><option key={name} value={name}>{name===viewerName?'Мои смены · '+name:name}</option>)}</Select></label>
    </div>{week&&<WeekPicker {...week} period={period} today={today} choose={date=>gotoSchedule(scheduleRoute(area,branch),date)}/>}
      <div className="schedule-source-row">
        {publication&&<p className="schedule-snapshot">График от <time dateTime={new Date(publication.imported_at).toISOString()}>
          {importedAt.format(new Date(publication.imported_at))} МСК</time></p>}
        <ScheduleSourceLinks branch={branch} owner={sourceOwner} allowed={sourceAllowed} staffUrl={sheetUrl} account={viewerId} revision={sourceRevision}/>
        <DriveRefresh label="Обновить график смен" disabled={sync==='loading'||sync==='checking'} aria-busy={sync==='loading'||sync==='checking'} onClick={refresh}/>
      </div>
      {publication&&week.dates[0]<publication.from&&<p className="schedule-message">Сохранённый график начинается {titleDay(publication.from,{day:'numeric',month:'long'})}.{canRefreshSource&&' Чтобы загрузить предыдущие смены, нажмите «Обновить график смен».'}</p>}
      {sync==='loading'&&<p className="schedule-message" role="status">Обновляем график…</p>}
      {sync==='ready'&&<p className="schedule-message" role="status">График актуален.</p>}
      {sync==='checking'&&<p className="schedule-message" role="status">График обновляется. Смены появятся здесь после загрузки.</p>}
      {sync==='unavailable'&&<p className="schedule-message" role="status">Связь с источником временно недоступна.{publication?' Показан последний сохранённый график.':''}</p>}
      {scopedError&&<><FormError message={scopedError}/>{error.retry&&<button type="button" className="button secondary" onClick={()=>setGeneration(n=>n+1)}>Повторить загрузку</button>}</>}
      {!result&&!scopedError&&<p className="schedule-message" role="status">Загружаем график…</p>}
      {result&&<div className="schedule-columns"><div className="schedule-tables">
        {assigned.map(id=><PublishedTable key={area+'/'+id} rows={filtered} week={week} today={today} area={area}
          branch={id} label={schedulePointLabel(id,locations)} publication={publication} viewerId={viewerId}/>)}
        {!assigned.length&&<p className="schedule-message">{needsReview?'Отметки за этот период есть в разделе «Требует уточнения».':person?'У выбранного сотрудника нет смен за этот период.':publication?'За этот период в таблице нет назначений.':'Опубликованный график пока недоступен.'}</p>}
      </div><ScheduleReview issues={review} rows={rows} week={week} manage={manageKitchen} person={person}/></div>}
    </>:<p className="schedule-message" role="status">Для этой точки график из Google Таблиц пока не подключён.</p>}
    {showExtraHours&&<ScheduleExtraHours key={area+'/'+extraDates[0]} area={area} day={extraDay} dates={extraDates}/>}
  </>;
}

function RegionalSource({saved}){
  const [opened,setOpened]=useState(false),[current,setCurrent]=useState(null),[url,setUrl]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function open(){
    setOpened(true);setError('');setBusy(true);
    try{const source=await api('schedule/source');setCurrent(source);setUrl(source.url);}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  async function save(e){
    e.preventDefault();if(!current||busy)return;setBusy(true);setError('');
    try{await api('schedule/source',{url,version:current.version});setOpened(false);saved();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <><button type="button" className="text-button" onClick={open}>Источник графика Домодедово</button>
    {opened&&<Dialog title="Источник графика Домодедово" onClose={()=>{if(!busy)setOpened(false);}}>
      <form className="form" onSubmit={save}><label>Google Таблица с листами «Бар» и «Кухня»<input required type="url" maxLength={1500} value={url} onChange={e=>setUrl(e.target.value)}/></label>
      <FormError message={error}/><button className="button primary" disabled={!current||busy}>Сохранить источник</button></form></Dialog>}</>;
}
export default function StaffSchedule({viewer,route,today}){
  const [sourceRevision,setSourceRevision]=useState(0);
  const locations=viewer.locations||[];
  let previous='';
  if(route.id==='local'){
    try{previous=window.localStorage.getItem('okta-schedule-venue/'+(viewer.active_format||'brew')+'/'+viewer.id);}catch{}
  }
  const selection=scheduleSelection(viewer,route.id,locations,previous);
  if(!selection)return <p className="schedule-message" role="status">Для вашей должности график смен недоступен.</p>;
  const detailArea=scheduleRecipeArea(viewer);
  return <div className="staff-schedule"><PublishedSheets key={viewer.id} {...selection} showExtraHours={!detailArea||detailArea===selection.area} canRefreshSource={detailArea!=='none'}
    day={route.day||today} today={today} locations={locations} sheetUrl={viewer.schedule_sheet_url} viewerId={viewer.id} viewerName={viewer.name}
    sourceOwner={viewer.is_owner} sourceAllowed={!detailArea} sourceRevision={sourceRevision} manageKitchen={canDo(viewer,'schedule.manage')}/>{viewer.is_owner&&<RegionalSource saved={()=>setSourceRevision(n=>n+1)}/>}</div>;
}
