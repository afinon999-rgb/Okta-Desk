import {pushAreas} from '../section-codes.js';
import React,{useMemo,useLayoutEffect,useEffect,useRef,useState} from 'react';
import {api,Dialog,Select,FormError,MetaTime} from './ui.jsx';

import {areaNames,clients,networks,linkLabel,contextLabel,stageLabel,reasons,versions,emptyFilters,diagnosticList,headline} from './diagnostic-list.js';

function Filters({value,change}){
  function field(key,title,choices,any){
    return <label>{title}<Select aria-label={title} value={value[key]} onChange={event=>change({...value,[key]:event.target.value})}>
      <option value="">{any}</option>
      {Object.entries(choices).map(([id,name])=><option key={id} value={id}>{name}</option>)}
    </Select></label>;
  }
  return <div className="failure-filters">
    <input type="search" value={value.text} maxLength={100} autoComplete="off" spellCheck={false}
      aria-label="Поиск по разделу, ошибке или коду" placeholder="Поиск" onChange={e=>change({...value,text:e.target.value})}/>
    <div>{field('surface','Среда',clients,'Все среды')}{field('link','Сеть',networks,'Все сети')}{field('version','Сборка',versions,'Все сборки')}</div>
    <button className="text-button" type="button" onClick={()=>change(emptyFilters)}>Сбросить</button>
  </div>;
}

function Incident({rows,show,person,busy,canIdentify,summaryRef,lookupError}){
  const first=headline(rows);
  const push=pushAreas.has(first.area);
  return <article className="failure-record">
    <div className="owner-ai-history-heading"><strong>{areaNames[first.area]||'Данные раздела'}</strong><MetaTime at={first.at}/></div>
    <p>{stageLabel(first)} · {reasons[first.cause]}{first.status>=400?' (HTTP '+first.status+')':''}</p>
    <div className="owner-ai-meta">
      <span>{clients[first.surface]}</span>{first.surface!=='server'&&<span>{linkLabel(first)}</span>}
      {rows.length>1&&<span>Событий в выборке · {rows.length}</span>}
    </div>
    {push&&<p className="muted">Выборка ошибок отправки без привязки к сотруднику. Показ на устройстве проверить по ней нельзя.</p>}
    {!push&&canIdentify&&first.linked&&(person?<p>Профиль · <strong>{person}</strong></p>:
      <button type="button" className="text-button" disabled={busy} onClick={()=>show(first.incident)}>Показать сотрудника</button>)}
    {lookupError&&<FormError message="Не удалось получить имя. Повторите запрос."/>}
    <details>
      <summary ref={summaryRef}>Технические данные</summary>
      <dl>
        <dt>Код группы</dt><dd>{first.incident}</dd>
        <dt>Код причины</dt><dd>{first.area} / {first.cause}</dd>
      </dl>
      {rows.map((row,index)=><p key={index}>{areaNames[row.area]||row.area} · {stageLabel(row)} · {reasons[row.cause]}
        <span className="failure-code">{row.area} / {row.cause} · {row.build==='other'?'Другая сборка при приёме':row.build.slice(0,12)}</span>
        {clients[row.surface]}{row.surface!=='server'&&' · '+linkLabel(row)+' · '+(row.seconds>=90?'90+':row.seconds)+' с'}{row.status?' · HTTP '+row.status:''}{row.file>=0?' · файл №'+row.file:''}
        {contextLabel(row)&&' · '+contextLabel(row)}
        {row.attempt?' · повтор '+row.attempt:''}{row.line?' · строка '+row.line+', позиция '+row.column:''}</p>)}
    </details>
  </article>;
}

export default function DiagnosticPanel({close}){
  const [data,setData]=useState(null),[person,setPerson]=useState(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[confirmed,confirm]=useState(false);
  const [lookupError,setLookupError]=useState(null);
  const request=useRef(),lookup=useRef(0),nextSummary=useRef(),focusNext=useRef(false);
  async function read(body){
    if(request.current)return;
    const ticket=++lookup.current;
    const controller=request.current=new AbortController();
    setBusy(true);setError('');setPerson(null);setLookupError(null);
    try{
      if(body){
        const result=await api('support/diagnostics/profile',body,controller.signal);
        if(body.incident){if(ticket===lookup.current&&!document.hidden&&!controller.signal.aborted)setPerson({incident:body.incident,name:result.name});return;}
        confirm(false);setData(null);
      }
      const result=await api('support/diagnostics',null,controller.signal);
      if(!controller.signal.aborted){setData(result);setLimit(20);}
    }catch(e){
      if(controller.signal.aborted)return;
      if(body?.incident){
        if(!document.hidden&&ticket===lookup.current)setLookupError(body.incident);
      }else setError(!body&&data?'Не удалось обновить диагностику. Показаны предыдущие данные.':e.message);
    }
    finally{if(controller===request.current){request.current=null;setBusy(false);}}
  }
  useEffect(()=>{
    read();
    const hide=()=>{if(document.hidden){lookup.current++;setPerson(null);setLookupError(null);}};
    document.addEventListener('visibilitychange',hide);
    return ()=>{document.removeEventListener('visibilitychange',hide);request.current?.abort();request.current=null;};
  },[]);
  useEffect(()=>{
    if(!person)return;
    const timer=setTimeout(()=>setPerson(null),30000);
    return ()=>clearTimeout(timer);
  },[person]);
  const [filters,setFilters]=useState(emptyFilters),[limit,setLimit]=useState(20);
  const {groups,counts,count,mobile}=useMemo(()=>diagnosticList(data?.items||[],filters,data?.currentBuild),[data,filters]);
  useLayoutEffect(()=>{
    if(focusNext.current)nextSummary.current?.focus();
    focusNext.current=false;
  },[limit]);
  function filter(next){lookup.current++;setPerson(null);setLookupError(null);setFilters(next);setLimit(20);}
  return <Dialog title="Диагностика" onClose={close} className="failure-panel">
    <div className="owner-ai-history-heading">
      <strong>Последние 7 дней</strong>
      <button type="button" className="button secondary" onClick={()=>read()} disabled={busy}>{busy?'Загружаем…':'Обновить'}</button>
    </div>
    <p className="muted">Время по Москве с точностью до 5 минут. Если связь оборвалась, сведения могут прийти позже.</p>
    <FormError message={error}/>
    {data&&<>
      {data.canIdentify?<details className="failure-option">
        <summary>Связь с профилем · {data.enabled?'включена':'выключена'}</summary>
        <p>Только для помощи при сбое. После включения связь для новых сбоев на телефонах и в браузерах появится через 5–10 минут. Имя доступно лично вам до 24 часов или до перезапуска сервера. При отключении связи удаляются сразу.</p>
        {!data.enabled&&<label><input type="checkbox" checked={confirmed} onChange={event=>confirm(event.target.checked)}/>
          Подтверждаю полномочия для всех сотрудников Окта-Брю, основания обработки и ознакомление сотрудников с правилами диагностики.</label>}
        <button type="button" className="button secondary" disabled={busy||!data.enabled&&!confirmed}
          onClick={()=>read({mode:data.enabled?'disable':'enable-after-notice'})}>{data.enabled?'Отключить и удалить связи':'Включить для новых сбоев'}</button>
      </details>:<p className="muted">Чтобы управлять связью с профилем и смотреть имя, войдите по почте.</p>}
      {!data.items.length?<p>Сведений о сбоях пока нет.</p>:<>
        <Filters value={filters} change={filter}/>
        <div className="failure-record failure-summary">
          <strong role="status">Найдено событий · {count} из {data.items.length}</strong>
          {data.truncated&&<p className="muted">Поиск по последним 200 событиям.</p>}
          {!count?<p>Совпадений нет. Измените условия или сбросьте фильтры.</p>:<>
        <dl className="failure-counts">
          <dt>Тайм-ауты</dt><dd>{counts.timeout}</dd>
          <dt>Медленные загрузки</dt><dd>{counts.slow}</dd>
          <dt>Ответы 5xx</dt><dd>{counts.unavailable}</dd>
          <dt>Мобильная сеть</dt><dd>{counts.cellular}</dd>
          <dt>Сеть неизвестна</dt><dd>{counts.unknown}</dd>
        </dl>
        {counts.cellular>0&&<p>В мобильной сети · тайм-ауты {mobile.timeout} · ошибки получения данных {mobile.network}</p>}
        <p className="muted">Учитываем сеть в начале и конце запроса, если устройство её сообщает. Смена сети сама по себе не доказывает причину сбоя. Категории могут пересекаться.</p>
          </>}
        </div>
      </>}
      {groups.slice(0,limit).map(([id,rows],index)=><Incident key={id} rows={rows} canIdentify={data.canIdentify} busy={busy} show={incident=>read({incident})}
        summaryRef={index===limit-20?nextSummary:undefined} lookupError={lookupError===id}
        person={person?.incident===id?person.name:''}/>)}
      {groups.length>limit&&<button type="button" className="button secondary failure-more" onClick={e=>{focusNext.current=e.detail===0;setLimit(n=>n+20);}}>Показать ещё</button>}
    </>}
  </Dialog>;
}
