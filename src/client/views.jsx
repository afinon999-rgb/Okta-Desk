import {PhotoPreview} from './photo-viewer.jsx';
import {PhotoImage} from './photo-image.jsx';
import {StaffContact} from './staff-contact.jsx';
import {GuideMedia} from './guide-media.jsx';
import {MaterialText} from './material-text.jsx';
import {DateInput} from './date-input.jsx';
import React,{useEffect,useState} from 'react';
import {useRecipeSearch} from './recipe-search.js';
import {workplaceDescription} from '../internal-workplaces.js';
import { MessagesSquare, CalendarDays, Clock3, Check, BookOpen, Paperclip, ChevronLeft, ChevronRight, Bell, ListChecks, Pencil, Trash2, Users, CalendarPlus, FileText, Sunrise, Sunset, Plus, Mountain, Building2,Utensils } from 'lucide-react';
import { areas,kinds,repeats,onDay,titleDay,dayDelta,cafeDay,taskUnix,shifts,shiftForTime,validDay,recipeSections } from '../shared.js';
import {DocumentReader,InlinePhoto} from './document-reader.jsx';
import {canDo,canEditMaterials,canManageTeam,canManageProfiles,canRemoveMaterial,canParticipate,isLeader,roleName,recipeDepartment} from '../roles.js';
import {canRemoveMember} from '../account-rights.js';
import {HomeNotes,HomeTasks} from './home-personal.jsx';
import {TaskComments} from './task-comments.jsx';
import {NewsPanel} from './news.jsx';
import {OverviewMaterials} from './overview-materials.jsx';
import { api,Dialog,FormError,Area,Avatar,Empty,Filters,IconButton,SectionTitle,MetaTime,taskTarget,kindIcon,Select } from './ui.jsx';
import { goto, gotoRecipes, gotoMaterialLibrary, returnFromDetail, materialReturnLabel } from './navigation.js';
import { formats,branchLabel } from '../collections.js';

import {qFilter,SearchBox} from './search-box.jsx';

function orderedTasks(tasks, completions) {
  const finished = new Set(completions.map(item=>item.task_id));
  return [...tasks].sort((a,b)=>Number(finished.has(a.id))-Number(finished.has(b.id)) ||
    a.time.localeCompare(b.time) || a.title.localeCompare(b.title,'ru'));
}

export function TaskList({tasks,data,day,onToggle,openTask,scheduled=false,pending}) {
  if (!tasks.length) return <Empty icon={CalendarDays} title={scheduled?'Расписаний пока нет':'На этот день задач нет'}/>;
  return <div className="task-list">{tasks.map(task=>{
    const done = !scheduled && data.completions.find(item=>item.task_id===task.id);
    const saving = pending.has(task.id+'@'+day);
    const locked = !canParticipate(data.viewer) || day>cafeDay() || (!!done && done.member_id!==data.viewer.id && !canDo(data.viewer,'tasks.manage',task.area));
    return <div className={'task-row'+(done?' completed':'')} key={task.id}>
      {scheduled ? <span className="sched-icon"><Clock3 size={18}/></span> :
        <button className="task-check" disabled={locked||saving} aria-busy={saving}
          onClick={()=>onToggle(task,!done,day)} aria-pressed={!!done}
          aria-label={(done?'Снять отметку — ':'Отметить выполненной — ')+task.title}>
          <span>{done && <Check size={14} strokeWidth={3}/>}</span>
        </button>}
      <button className="task-text" onClick={()=>openTask(task,day)}>
        <span className="task-copy"><strong>{task.title}</strong><span className="task-meta">
          <Area code={task.area} label="Раздел"/><span>Кому · {taskTarget(task,data)}</span>{scheduled&&<span>{repeats[task.repeat_mode]}</span>}{done&&<span>Выполнил(а) {done.name}</span>}
        </span></span><span className="time-chip">{task.time}</span>
      </button>
    </div>;
  })}</div>;
}

export function Overview({data,day,onToggle,openTask,pending}) {
  return <div className="board-grid">
    <NewsPanel news={data.news} region={data.region}/>
    <HomeTasks data={data} day={day} onToggle={onToggle} openTask={openTask} pending={pending}/>
    {isLeader(data.viewer)&&<HomeNotes notes={data.home_notes}/>}
    <OverviewMaterials key={data.viewer.id} data={data}/>
  </div>;
}

export function RecipeDirectory({viewer,query='',area='*',except=null}){
  const searching=Boolean(query.trim());
  const permitted=recipeDepartment(viewer);
  const icons={kitchen:Utensils,moscow:Building2,kmv:Mountain};
  const entries=Object.entries(recipeSections).filter(([id])=>{
    const department=id==='kitchen'?'kitchen':'bar';
    return id!==except&&(!permitted||permitted===department)&&(area==='*'||area===department);
  });
  const {sections,error,loading}=useRecipeSearch(viewer,query,area,entries.length>0&&(!except||searching));
  if(!entries.length||except&&!searching)return null;
  if(searching){
    const hits=entries.filter(([id])=>sections?.[id]?.total);
    if(except&&!hits.length&&!error)return null;
    return <section className="recipe-lookup" aria-label="Результаты поиска техкарт" aria-busy={loading}>
      {loading&&<p role="status">Ищем в сохранённых техкартах…</p>}
      {error&&<p role="alert">{error}</p>}
      {sections&&!hits.length&&<p role="status">По этому запросу техкарт нет.</p>}
      {hits.map(([id,title])=><section key={id}><h3>{title} <small>{sections[id].total}</small></h3>
        <ul>{sections[id].matches.map(card=><li key={card.id}><button type="button" onClick={()=>gotoRecipes(id,card.id,{q:query})}>
          <span><strong>{card.title}</strong>{card.section&&card.section!==card.title&&<small>{card.section}</small>}</span><ChevronRight size={16} aria-hidden="true"/>
        </button></li>)}</ul>
        {sections[id].total>sections[id].matches.length&&<button type="button" className="text-button" onClick={()=>gotoRecipes(id,'',{q:query})}>Все результаты · {sections[id].total}</button>}
      </section>)}
    </section>;
  }
  return <nav className="recipe-regions" aria-label="Каталог техкарт">
    <h2>Техкарты</h2>
    <div>{entries.map(([id,title])=>{
      const Icon=icons[id];
      return <button key={id} type="button" onClick={()=>gotoRecipes(id)}><Icon size={18} aria-hidden="true"/><span><strong>{title}</strong>
        {sections&&<small>Найдено · {sections[id].total}</small>}</span><ChevronRight size={16} aria-hidden="true"/></button>;
    })}</div>
  </nav>;
}

const staffDocuments={
  guide:{label:'Инструкции',create:'Создать инструкцию',empty:'Инструкций пока нет'},
  checklist:{label:'Чек-листы',create:'Создать чек-лист',empty:'Чек-листов пока нет'}
};
function MaterialFiles({cards,select}){
  return <ul className="material-files">{cards.map(card=>{
    const Icon=kindIcon[card.kind];
    return <li key={card.id}><button type="button" onClick={()=>select(card)}>
      <Icon size={18} aria-hidden="true"/><span><strong>{card.title}</strong><small>{kinds[card.kind]} · {areas[card.area]}</small></span><ChevronRight size={16} aria-hidden="true"/>
    </button></li>;
  })}</ul>;
}
export function Materials({data,select,filters,setFilters,createDocument,initialKind}) {
  const [expanded,setExpanded]=useState(false);
  const {query} = filters;
  const [choseArea,setChoseArea]=useState(false);
  const area=!choseArea&&filters.area==='*'&&data.viewer.profile?.area==='kitchen'&&canEditMaterials(data.viewer,'kitchen')?'kitchen':filters.area;
  const documentKind=initialKind||'guide';
  const section=staffDocuments[documentKind];
  const change = values=>setFilters(current=>({...current,...values}));
  const showRegions=data.viewer.active_format==='brew'&&recipeDepartment(data.viewer)!=='none';
  const searching=Boolean(query.trim()), filtered=searching||area!=='*';
  if(!initialKind)return <><SearchBox value={query} onChange={query=>change({query})} placeholder="Найти по названию блюда или напитка"/>
    {showRegions&&<RecipeDirectory viewer={data.viewer} query={query}/>}
    {showRegions&&data.viewer.is_owner&&<button type="button" className="text-button" onClick={()=>gotoRecipes()}>Подключение Google Диска</button>}</>;
  const found=data.materials.filter(card=>{
    if(card.sample||card.kind==='recipe')return false;
    if(area!=='*'&&card.area!==area&&card.area!=='all')return false;
    return !searching||qFilter([card.title,card.summary,card.steps].join(' '),query);
  });
  const documents=found.filter(card=>card.kind===documentKind);
  const others=found.filter(card=>!Object.hasOwn(staffDocuments,card.kind));
  const files=(expanded||filtered)&&<MaterialFiles cards={others} select={select}/>;
  return <><SearchBox value={query} onChange={query=>change({query})} placeholder="Инструкция или чек-лист"/>
    <section className="staff-documents" data-swipe-scope aria-label="Инструкции и чек-листы">
      <Filters label="Направление документов" value={area} setValue={area=>{setChoseArea(true);change({area});}}
        items={[['*','Все'],['bar','Бар'],['kitchen','Кухня'],...(data.materials.some(card=>card.area==='service'&&!card.sample)?[['service','Хозяйство']]:[])]}/>
      <div className="staff-document-controls">
        <div className="staff-document-switch" data-swipe-tabs role="group" aria-label="Вид документа">{Object.entries(staffDocuments).map(([kind,item])=>
          <button type="button" key={kind} aria-pressed={documentKind===kind} onClick={()=>gotoMaterialLibrary(kind)}>{item.label}</button>)}</div>
        {createDocument&&(area==='*'?Object.keys(areas).some(department=>canEditMaterials(data.viewer,department,documentKind)):canEditMaterials(data.viewer,area,documentKind))&&<button type="button" className="text-button staff-document-create" data-kind={documentKind} onClick={()=>createDocument(documentKind,area)}>
          <Plus size={16} aria-hidden="true"/><span>{section.create}</span></button>}
      </div>
      {documents.length?<MaterialFiles cards={documents} select={select}/>:<p className="staff-documents-empty">{filtered?'По выбранным условиям ничего не найдено':section.empty}</p>}
      {!documents.length&&documentKind==='checklist'&&area==='kitchen'&&data.viewer.role==='sousChef'&&!data.viewer.is_owner&&canEditMaterials(data.viewer,'kitchen','checklist')&&<p className="muted sous-chef-checklist-hint">Вы можете создавать и редактировать чек-листы в разделе «Кухня». Чек-листы раздела «Бар» доступны для чтения.</p>}
    </section>
    {others.length>0&&(filtered?files:<details className="material-files-fold" open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}><summary>Другие материалы</summary>{files}</details>)}</>;
}
export function MaterialDetail({card,data,edit,onRemoved,saved=false}){
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function remove(){
    if(busy)return;setBusy(true);setError('');
    try{await api('material/remove',{id:card.id,version:card.version});await onRemoved();}
    catch(e){setError(e.message);setBusy(false);}
  }
  const lines=(s)=>s.split(/\r?\n/).map(x=>x.trim()).filter(Boolean), I=kindIcon[card.kind];
  const image=card.file_type?.startsWith('image/')?'/api/material-preview?id='+encodeURIComponent(card.id):card.photo;
  return <div className="material-detail"><button className="back" onClick={()=>returnFromDetail('materials')}><ChevronLeft size={17}/>{materialReturnLabel()}</button>
    <article className="document"><div className="document-intro"><div><div className="doc-tags"><span className="type-tag"><I size={14}/>{kinds[card.kind]}</span><Area code={card.area}/></div>
      <h1>{card.title}</h1>{card.summary&&<p>{card.summary}</p>}<div className="doc-meta">Версия {card.version} · {titleDay(cafeDay(card.updated_at),{day:'numeric',month:'long',year:'numeric'})}{card.editor&&' · '+(data.members.find(m=>m.id===card.editor)?.name||'Команда')}<div style={{display:'grid'}}><span aria-hidden="true" style={{gridArea:'1 / 1',visibility:'hidden'}}>Материал сохранён</span><span role="status" style={{gridArea:'1 / 1'}}>{saved?'Материал сохранён':null}</span></div></div></div>{image&&<PhotoPreview name={card.file_name} mime={card.file_type} src={image}/>}</div>
      <div className="document-body">{!!card.sample&&<div className="note"><FileText size={17}/><span>Образец для заполнения. Шеф может адаптировать его под рецептуру и стандарты кофейни.</span></div>}
      {card.kind==='recipe'&&card.yield_text&&<div className="portion"><span>Выход</span><strong>{card.yield_text}</strong></div>}
      {card.kind==='recipe'&&card.ingredients&&<section><h2>Ингредиенты</h2><ul className="ingredient-list">{lines(card.ingredients).map((s,i)=><li key={i}>{s}</li>)}</ul></section>}
      {card.steps&&<section><h2>{card.kind==='recipe'?'Приготовление и подача':card.kind==='checklist'?'Порядок действий':'Содержание'}</h2>{card.kind==='recipe'?<ol className="instructions">{lines(card.steps).map((s,i)=><li key={i}>{s}</li>)}</ol>:<MaterialText value={card.steps}/>}</section>}
      {card.file_name&&canDo(data.viewer,'files.download')&&<p><a className="button secondary" href={'/api/file?id='+encodeURIComponent(card.id)} target="_blank" rel="noreferrer"><Paperclip size={16}/>{card.file_name}</a></p>}
      {card.file_type?.startsWith('image/')&&!canDo(data.viewer,'files.download')&&<InlinePhoto src={image} name={card.file_name} buttonLabel="Посмотреть фото"/>}
      {card.file_type==='application/pdf'&&!canDo(data.viewer,'files.download')&&<DocumentReader source="material" id={card.id} name={card.file_name}/>}
      {card.kind==='guide'&&<GuideMedia key={card.id} viewer={data.viewer} card={card}/>}
      {canEditMaterials(data.viewer,card.area,card.kind)&&<button className="button secondary" onClick={()=>edit(card)}><Pencil size={16}/>Редактировать материал</button>}
      {card.kind==='checklist'&&card.area==='bar'&&data.viewer.role==='sousChef'&&!data.viewer.is_owner&&canEditMaterials(data.viewer,'kitchen','checklist')&&<p className="muted sous-chef-checklist-hint">Этот чек-лист относится к разделу «Бар» и доступен вам для чтения. Создавать и редактировать чек-листы можно в разделе «Кухня».</p>}
      {canRemoveMaterial(data.viewer,card.area,card.kind)&&['guide','checklist'].includes(card.kind)&&<button className="text-button danger" onClick={()=>setConfirm(true)}><Trash2 size={16}/>Удалить материал</button>}
      </div></article>
      {confirm&&<Dialog title="Удалить материал?" onClose={()=>{if(!busy)setConfirm(false);}}><p>{card.title}</p><FormError message={error}/><div className="button-row"><button className="button secondary" disabled={busy} onClick={()=>setConfirm(false)}>Отмена</button><button className="button danger" disabled={busy} onClick={remove}>Удалить</button></div></Dialog>}</div>;
}
function WeekPicker({day,setDay}){
  const weekday=(new Date(day+'T12:00:00Z').getUTCDay()+6)%7;
  return <div className="week-days" role="group" aria-label="Дни недели">
    {Array.from({length:7},(_,i)=>dayDelta(day,i-weekday)).map(d=><button key={d} type="button" disabled={!validDay(d)} aria-pressed={d===day} aria-label={titleDay(d)} onClick={()=>setDay(d)}>
      <small>{titleDay(d,{weekday:'short'})}</small><strong>{Number(d.slice(-2))}</strong></button>)}
  </div>;
}
export function Tasks({data,day,setDay,openTask,onToggle,settings,pending,filters,setFilters,addToShift}){
  const {mode,area:filter}=filters,today=cafeDay();
  const tasks=data.tasks.filter(t=>(mode==='schedule'||onDay(t,day))&&(filter==='*'||t.area===filter));
  const rowProps={data,day,onToggle,openTask,pending};
  const finished=new Set(data.completions.map(c=>c.task_id));
  const show=t=>!filters.openOnly||!finished.has(t.id);
  const outside=tasks.filter(t=>!shiftForTime(t.time)&&show(t));
  return <><div className="task-controls"><Filters value={mode} setValue={mode=>setFilters(current=>({...current,mode}))} label="Вид напоминаний" items={Object.entries({day:'По дням',schedule:'Все расписания'})}/><button className="button secondary" onClick={settings}><Bell size={16}/>Настроить сигнал</button></div>
    <div className="panel full-panel task-days"><div className="day-head">{mode==='day'?<div className="task-date-controls">
      <IconButton icon={ChevronLeft} label="Предыдущий день" disabled={!validDay(dayDelta(day,-1))} onClick={()=>setDay(dayDelta(day,-1))}/>
      <DateInput aria-label="Выберите день" min="2000-01-01" max="2099-12-31" value={day} onChange={value=>{if(value)setDay(value);}}/>
      <IconButton icon={ChevronRight} label="Следующий день" disabled={!validDay(dayDelta(day,1))} onClick={()=>setDay(dayDelta(day,1))}/>
      {day!==today&&<button className="text-button" onClick={()=>setDay(today)}>Сегодня</button>}</div>:<h2>Расписания задач</h2>}
      <Select aria-label="Направление задач" value={filter} onChange={e=>setFilters({...filters,area:e.target.value})}><option value="*">Все разделы</option>{Object.entries(areas).map(([k,l])=><option key={k} value={k}>{l}</option>)}</Select></div>
      {mode==='schedule'?<TaskList tasks={tasks} scheduled {...rowProps}/>:<>
        <WeekPicker day={day} setDay={setDay}/>
        <label className="open-task-filter"><input type="checkbox" checked={Boolean(filters.openOnly)} onChange={e=>setFilters({...filters,openOnly:e.target.checked})}/>Только невыполненные</label>
        {shifts.map((shift,i)=>{const all=tasks.filter(t=>shiftForTime(t.time)===shift),items=all.filter(show),Icon=i===0?Sunrise:Sunset;
          return <section key={shift.id} className="task-shift" aria-labelledby={'shift-'+shift.id}><header>
            <span className="shift-icon"><Icon size={20}/></span><div><h2 id={'shift-'+shift.id}>{shift.label}</h2><span>{shift.start}–{shift.end}{all.length>0&&' · Выполнено '+all.filter(t=>finished.has(t.id)).length+' из '+all.length}</span></div>
            {addToShift&&<button type="button" className="text-button shift-add" aria-label={'Добавить задачу · '+shift.label} onClick={()=>addToShift(shift.start)}><Plus size={16}/>Добавить задачу</button>}</header>
            {items.length?<TaskList tasks={orderedTasks(items,data.completions)} {...rowProps}/>:<p className="shift-empty">{all.length?'Все задачи смены выполнены.':'На эту смену задач нет.'}</p>}</section>;})}
        {!!outside.length&&<section className="task-shift"><header><Clock3 size={18}/><h2>Вне смен</h2></header><TaskList tasks={orderedTasks(outside,data.completions)} {...rowProps}/></section>}
      </>}</div><p className="muted timezone"><Clock3 size={14}/>Время кофейни · Москва (UTC+3)</p></>;
}
export function TaskDetail({t,data,day,edit,remove,onToggle,pending,error}){
  const done=data.completions.find(c=>c.task_id===t.id)&&onDay(t,day)?data.completions.find(c=>c.task_id===t.id):null;
  const card=data.materials.find(c=>c.id===t.material_id);const lead=canDo(data.viewer,'tasks.manage',t.area),canDelete=canDo(data.viewer,'tasks.delete',t.area);
  let calendarDay=t.repeat_mode==='once'?t.start_date:day<t.start_date?t.start_date:day;
  for(let i=0;i<7&&!onDay(t,calendarDay);i++) calendarDay=dayDelta(calendarDay,1);
  const stamp=ms=>new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
  const ms=taskUnix(calendarDay,t.time), google=new URL('https://calendar.google.com/calendar/render');
  const venue=(data.viewer.task_locations||data.viewer.locations)?.find(p=>p.id===t.branch);
  google.search=new URLSearchParams({action:'TEMPLATE',text:t.title,details:t.details,...venue&&{location:[venue.place,venue.address].filter(Boolean).join(', ')},dates:stamp(ms)+'/'+stamp(ms+900000),ctz:'Europe/Moscow',...(t.repeat_mode!=='once'?{recur:'RRULE:'+(t.repeat_mode==='daily'?'FREQ=DAILY':'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')}:{})}).toString();
  return <div className="detail-stack"><div className="doc-tags"><span className="task-venue-tag">{branchLabel(t.branch)}</span><Area code={t.area} label="Раздел"/>{!!t.sample&&<span className="sample-tag">Пример задания</span>}</div><h3 className="task-detail-title">{t.title}</h3>
    <div className="facts"><div><Clock3/><span>Время</span><strong>{t.time} МСК · {shiftForTime(t.time)?.label||'Вне смен'}</strong></div><div><CalendarDays/><span>Расписание</span><strong>{repeats[t.repeat_mode]} · {titleDay(calendarDay,{day:'numeric',month:'short'})}</strong></div><div><Users/><span>Для кого</span><strong>{taskTarget(t,data)}</strong></div></div>
    {t.details&&<p className="body-text">{t.details}</p>}{card&&<button className="linked-card" onClick={()=>goto('materials',card.id)}><BookOpen size={20}/><span><small>Материал к задаче</small><strong>{card.title}</strong></span></button>}
    {t.id==='handoff'&&<button className="button secondary" onClick={()=>goto('topics','handover')}><MessagesSquare size={16}/>Открыть передачу смены</button>}
    {done&&<p className="done-note"><Check size={15}/>Отметка о выполнении · {done.name}, <MetaTime at={done.done_at}/></p>}
    {canParticipate(data.viewer)&&onDay(t,day)&&day<=cafeDay()&&<button className={'button '+(done?'secondary':'primary')} disabled={pending.has(t.id+'@'+day)||!!done&&done.member_id!==data.viewer.id&&!lead} onClick={()=>onToggle(t,!done,day)}><Check size={16}/>{done?'Снять отметку':'Отметить выполненным'}</button>}
    <FormError message={error}/>
    {canParticipate(data.viewer)&&<details className="calendar-details"><summary><CalendarPlus size={17}/>Добавить в календарь телефона</summary><div><p>Сохраните событие и проверьте время оповещения в календаре. Календарь сможет напомнить и при закрытом приложении. Изменённое расписание нужно перенести повторно.</p><div className="button-row"><a className="button secondary" href={'/api/calendar?id='+encodeURIComponent(t.id)+'&day='+calendarDay}>Файл для календаря (.ics)</a><a className="button secondary" href={google.href} target="_blank" rel="noreferrer">Google Календарь</a></div></div></details>}
    <TaskComments key={t.id} taskId={t.id} canPost={canParticipate(data.viewer)}/>
    {(lead||canDelete)&&<div className="detail-admin">{lead&&<button className="text-button" onClick={()=>edit(t)}><Pencil size={15}/>Редактировать</button>}{canDelete&&<button className="text-button danger" onClick={()=>remove(t)}><Trash2 size={15}/>Удалить</button>}</div>}</div>;
}
export function Team({data,editRole,profile,removeAccount,refresh}){
  const [q,setQ]=useState(''),[contact,setContact]=useState(null);
  const members=data.members.filter(m=>qFilter(m.name+' '+roleName(m)+' '+(m.workplace_name?workplaceDescription(m):''),q));
  return <div className="team-roster team-directory"><div className="view-tools">
    <SearchBox value={q} onChange={setQ} placeholder="Имя, роль или точка"/></div>
    <section className="panel"><SectionTitle icon={Users} title={'Сотрудники · '+data.members.length}/>
      {members.map(m=><div key={m.id} className="member-row"><button type="button" className="text-button" aria-label={'Профиль · '+m.name} disabled={m.contact_available===false} onClick={()=>setContact(m.id)}><Avatar id={m.id} version={m.avatar_version} name={m.name}/></button><span className="row-copy">
        <button className="text-button" disabled={m.contact_available===false} onClick={()=>setContact(m.id)}>{m.name}{m.id===data.viewer.id&&<small className="inline-hint">Вы</small>}</button><small>{roleName(m)} · {m.dual_access||m.is_owner?'Оба формата':formats[m.home_format]}</small>{m.workplace_name&&<small>{workplaceDescription(m)}</small>}</span>
        {!data.viewer.is_owner&&m.id===data.viewer.id&&profile?<IconButton icon={Pencil} label="Открыть профиль" onClick={profile}/>:
          <div className="member-controls">{(canManageProfiles(data.viewer)||data.viewer.payroll_grant)&&(data.viewer.is_owner||!m.is_owner&&!m.dual_access&&m.id!==data.viewer.id&&m.home_format===data.viewer.active_format)&&<IconButton icon={Pencil} label={'Редактировать профиль · '+m.name} onClick={()=>editRole(m)}/>}{m.id!==data.viewer.id&&canRemoveMember(data.viewer,m)&&<IconButton icon={Trash2} label={'Убрать сотрудника в архив · '+m.name} onClick={()=>removeAccount(m)}/>}</div>}</div>)}
      {!members.length && <Empty icon={Users} title="Сотрудник не найден" action={<button className="text-button" onClick={()=>setQ('')}>Очистить поиск</button>}/>}
    </section>{contact&&<StaffContact id={contact} directory={{viewer:data.viewer}} onSaved={refresh} onClose={()=>setContact(null)}/>}<p className="roster-note">В списке видны сотрудники с одобренным доступом.</p></div>;
}
