import React from 'react';
import {ArrowUpRight,Check,ChevronRight,Clock3,NotebookPen,Plus} from 'lucide-react';
import {branchLabel} from '../collections.js';
import {canParticipate} from '../roles.js';
import {dayDelta,titleDay} from '../shared.js';
import {goto} from './navigation.js';
import {MetaTime} from './ui.jsx';
import './home-personal.css';

function dayLabel(date,today){
  if(date===today)return 'Сегодня';
  if(date===dayDelta(today,1))return 'Завтра';
  return titleDay(date,{day:'numeric',month:'short',...(date.slice(0,4)!==today.slice(0,4)?{year:'numeric'}:{})});
}

function PersonalHeading({title, actionLabel, onOpen}){
  return <header className="personal-home-heading"><h2>{title}</h2>
    <button type="button" title={actionLabel} aria-label={actionLabel} onClick={onOpen}><ArrowUpRight size={22} aria-hidden="true"/></button>
  </header>;
}

export function HomeTasks({data,day,onToggle,openTask,pending}){
  const tasks=data.home_tasks;
  return <section className="panel personal-home-card personal-tasks">
    <PersonalHeading title="Мои задачи" actionLabel="К расписанию" onOpen={()=>goto('tasks')}/>
    {!tasks?<p className="personal-home-empty" role="status">Загружаем задачи…</p>:tasks.length?
      <ul className="personal-home-list">{tasks.map(task=><li key={task.id} className="personal-home-task">
        {canParticipate(data.viewer)&&task.day<=day&&<button className="personal-home-check" type="button"
          aria-label={'Отметить выполненной — '+task.title} disabled={pending.has(task.id+'@'+task.day)}
          onClick={()=>onToggle(task,true,task.day)}><Check size={16} aria-hidden="true"/></button>}
        <button type="button" className="personal-home-row" onClick={()=>openTask(task,task.day)}>
          <span><strong>{task.title}</strong>
            <small><span className={task.day<day?'personal-overdue':undefined}>{task.day<day?'Просрочена · ':''}{dayLabel(task.day,day)} · {task.time}</span>
              {task.branch&&' · '+branchLabel(task.branch,data.viewer.locations)}</small></span>
          <ChevronRight size={16} aria-hidden="true"/>
        </button></li>)}</ul>:<p className="personal-home-empty">У вас нет назначенных задач.</p>}
  </section>;
}

export function HomeNotes({notes}){
  return <section className="panel personal-home-card personal-notes">
    <PersonalHeading title="Мои записи" actionLabel="Все записи" onOpen={()=>goto('notebook')}/>
    {!notes?<p className="personal-home-empty" role="status">Загружаем записи…</p>:notes.length?
      <ul className="personal-home-list">{notes.map(note=><li key={note.id}>
        <button className="personal-home-row" type="button" onClick={()=>goto('notebook',note.id)}>
          <NotebookPen size={18} aria-hidden="true"/><span><strong>{note.excerpt}</strong>
            {note.due_at!=null&&<small><Clock3 size={13} aria-hidden="true"/> <MetaTime at={note.due_at}/> МСК</small>}</span>
          <ChevronRight size={16} aria-hidden="true"/></button></li>)}</ul>:
      <div className="personal-home-empty">Активных записей пока нет.</div>}
    {notes&&<button className="personal-home-add" type="button" onClick={()=>goto('notebook','new')}><Plus size={16}/>Добавить запись</button>}
  </section>;
}
