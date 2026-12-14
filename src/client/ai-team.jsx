import React,{useEffect,useRef,useState} from 'react';
import {CircleStop,GitPullRequest,Pause,Play,RefreshCw,Send} from 'lucide-react';
import {apiWithTimeout} from './api.js';
import {Field,FormError} from './ui.jsx';

const statuses={
  queued:'В очереди',running:'В работе',paused:'На паузе',stopped:'Остановлено',
  blocked:'Требует внимания',ready:'Готово к проверке',done:'Выполнено'
};
const stages={
  plan:'Планирование',design:'Дизайн',develop:'Разработка',checks:'Автопроверки',qa:'Тестирование',
  review:'Проверка руководителем',github:'GitHub',release:'Выпуск',queued:'В очереди',done:'Выполнено'
};

function TeamTask({task,paused,busy,request}){
  const {id,status,stage,goal,round,tokens,summary,pr_url}=task;
  const canStop=['queued','running','paused'].includes(status);
  const canRetry=['blocked','stopped'].includes(status)||status==='paused'&&!paused;
  const label=statuses[status]||status,step=stages[stage]||stage;
  return <article className="ai-task" aria-label={'Задание №'+id}>
    <div className="ai-row">
      <strong className={'ai-status '+status}>№{id} · {label}</strong>
      {step&&step!==label&&<span>{step}</span>}
      {round>0&&<span>Раунд {round}</span>}
      <span>Токенов {tokens.toLocaleString('ru-RU')}</span>
    </div>
    <p>{goal}</p>
    {summary&&<p className="muted">{summary}</p>}
    <div className="ai-row">
      {/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\/?$/.test(pr_url)&&
        <a className="text-button" href={pr_url} target="_blank" rel="noopener noreferrer"><GitPullRequest size={16}/>Изменения на GitHub</a>}
      {canStop&&<button className="text-button danger" disabled={busy} onClick={()=>request({action:'stop',id})}>Остановить задание</button>}
      {canRetry&&<button className="text-button" disabled={busy||paused} onClick={()=>request({action:'resume',id})}>Вернуть в очередь</button>}
    </div>
  </article>;
}

export function AiTeam(){
  const [team,setTeam]=useState(null),[goal,setGoal]=useState('');
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[updated,setUpdated]=useState('');
  const pending=useRef(null),submission=useRef(null);

  async function request(command){
    const action=command?.action||'refresh';
    // Emergency stop takes precedence even if a refresh or another command is slow.
    if(pending.current&&(action!=='stopall'||pending.current.action==='stopall'))return;
    pending.current?.abort();
    if(action==='task'&&submission.current?.goal!==command.goal){
      submission.current={goal:command.goal,key:crypto.randomUUID()};
    }
    const key=action==='task'?submission.current.key:undefined;
    const current={action,...apiWithTimeout('ai-team',command,12000,key)};
    pending.current=current;
    setBusy(action);
    setError('');
    try{
      const result=await current.result;
      if(pending.current!==current)return;
      setTeam(result);
      setUpdated(new Date().toLocaleTimeString('ru-RU'));
      if(action==='task'){submission.current=null;setGoal('');}
    }catch(e){
      if(pending.current!==current)return;
      if([401,403,404].includes(e.status))setTeam(null);
      else setError(e.message);
    }finally{
      if(pending.current===current){pending.current=null;setBusy('');}
    }
  }
  useEffect(()=>{
    request();
    return ()=>{pending.current?.abort();pending.current=null;};
  },[]);

  if(!team?.enabled&&!error)return null;
  const refresh=<button className="text-button" disabled={!!busy} onClick={()=>request()}>
    <RefreshCw size={15} aria-hidden="true"/>{busy==='refresh'?'Обновляем…':'Обновить'}
  </button>;
  if(!team?.enabled)return <div className="connection-error" role="alert"><span>Команда ИИ. {error}</span>{refresh}</div>;
  const {tasks,paused,limits}=team;
  const {remaining_percent:remaining,reserve_percent:reserve}=limits;
  const taskRow=task=><TeamTask key={task.id} task={task} paused={paused} busy={!!busy} request={request}/>;
  const completed=tasks.filter(task=>task.status==='done');

  function submit(event){
    event.preventDefault();
    if(goal.trim()&&!paused)request({action:'task',goal:goal.trim()});
  }
  return <section className="panel ai-team" aria-labelledby="ai-team-title">
    <header className="ai-row">
      <div>
        <h2 id="ai-team-title">Команда ИИ</h2>
        <small role="status">{paused?'Очередь на паузе':'Обновлено в '+updated}</small>
      </div>
      {refresh}
      <div className="button-row">
        <button className="button secondary" disabled={!!busy} onClick={()=>request({action:paused?'resume':'pause'})}>
          {paused?<><Play size={16}/>Возобновить</>:<><Pause size={16}/>Пауза</>}
        </button>
        <button className="button danger-bg" disabled={busy==='stopall'} onClick={()=>request({action:'stopall'})}>
          <CircleStop size={16}/>{busy==='stopall'?'Останавливаем…':'Остановить всё'}
        </button>
      </div>
    </header>
    <FormError message={error}/>
    <div className="ai-row">
      <span>{remaining==null?'Остаток лимита неизвестен':'Остаток лимита '+remaining+'%'}</span>
      <span>Резерв {reserve}%</span>
    </div>
    <details>
      <summary>Состав команды</summary>
      <dl>
        <dt>Руководитель</dt><dd>GPT-6.3 Astra max</dd>
        <dt>Разработчик</dt><dd>GPT-6.1 Sol medium</dd>
        <dt>Дизайнер по необходимости</dt><dd>GPT-6.3 Astra max</dd>
        <dt>Тестировщик</dt><dd>GPT-6.1 Sol low</dd>
      </dl>
    </details>
    <form onSubmit={submit}>
      <Field label="Новое задание"><textarea rows={2} maxLength={4000} required value={goal} readOnly={busy==='task'}
        onChange={event=>setGoal(event.target.value)} placeholder="Что изменить в Okta-Desk и как проверить результат?"/></Field>
      <button className="button primary" disabled={!!busy||paused||!goal.trim()}><Send size={16}/>{busy==='task'?'Отправляем…':'Дать задание'}</button>
    </form>
    {tasks.filter(task=>task.status!=='done').map(taskRow)}
    {completed.length>0&&<details><summary>Выполненные задания ({completed.length})</summary>{completed.map(taskRow)}</details>}
  </section>;
}
