import {DriveRefresh} from './drive-refresh.jsx';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {BookOpen,ChevronLeft,Coffee,ExternalLink,FileUp,Search,Utensils} from 'lucide-react';
import {recipeDepartment} from '../roles.js';
import {recipeSourceUrl} from '../recipe-source.js';
import {recipeSections,recipeCardId,recipeSearchWords,recipeSearchIndex} from '../shared.js';
import {api,Empty,FormError,IconButton,Select} from './ui.jsx';
import {RecipeDirectory} from './views.jsx';
import {goto,gotoRecipes} from './navigation.js';
import {isDeskAndroid} from './android-notice-setup.jsx';

const checkedDate=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});

function OwnerConnection({onSave}){
  const [info,setInfo]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function load(){try{setInfo(await api('recipes/connect'));}catch(e){setError(e.message);}}
  async function select(event){
    const file=event.target.files?.[0];event.target.value='';
    if(!file)return;
    setBusy(true);setError('');
    try{
      if(file.size>1800000)throw Error('Размер файла должен быть меньше 1,8 МБ.');
      let data;
      try{data=JSON.parse(await file.text());}catch{throw Error('Выберите файл подключения в формате JSON.');}
      await api('recipes/connect',data);
      await load();onSave();
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <details className="recipe-connection" onToggle={e=>{if(e.currentTarget.open&&!info)load();}}>
    <summary>Подключение Google Диска</summary>
    {info&&<p role="status">Источников подключено: {info.sources.length} из 3. {info.reader?'Аккаунт чтения: '+info.reader:'Аккаунт для обновления пока не подключён.'}</p>}
    {info?.sources.length>0&&<dl className="recipe-saved-counts">{Object.entries(recipeSections).filter(([id])=>info.counts?.[id]!==undefined).map(([id,name])=>
      <div key={id}><dt>{name}</dt><dd>{info.counts[id]}</dd></div>)}</dl>}
    {info?.history?.length>0&&<details><summary>Архив версий техкарт</summary>{info.history.map(item=><p key={item.id}><a download href={'/api/recipes/connect?version='+item.id}>{recipeSections[item.slot]} · {checkedDate.format(item.checkedAt)} · {item.count} карточек</a></p>)}</details>}
    <p>Загрузите закрытый файл техкарт. Для обновления из Google загрузите JSON-ключ сервисного аккаунта с правом читателя этих трёх файлов.</p>
    <label className="recipe-import"><FileUp size={18}/>{busy?'Сохраняем…':'Выбрать файл подключения'}<input type="file" accept=".json,application/json" disabled={busy} onChange={select}/></label>
    {error&&<FormError message={error}/>}
  </details>;
}
function RecipeCard({card,source,selected}){
  const url=recipeSourceUrl(source,card);
  const [expanded,setExpanded]=useState(selected),element=useRef(null);
  useEffect(()=>{if(selected){setExpanded(true);element.current?.scrollIntoView?.({block:'nearest'});}},[selected]);
  return <details ref={element} open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary><span>{card.section&&card.section!==card.title&&<small>{card.section}</small>}<strong>{card.title}</strong></span></summary>
    {expanded&&<div>{card.lines.length?card.lines.map((line,i)=><p key={i}>{line}</p>):<p>В исходном листе указано только название.</p>}
      {url&&<a className="recipe-original" href={url} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer"><ExternalLink size={16}/>Открыть эту техкарту в Google</a>}
    </div>}
  </details>;
}
function RecipeSource({source,query,openId,onUpdate}){
  const {slot,cards,url,checkedAt}=source;
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [sheetFilter,setSheetFilter]=useState(''),[limit,setLimit]=useState(40);
  const pending=useRef(false),Icon=slot==='kitchen'?Utensils:Coffee;
  async function refresh(){
    if(pending.current)return;
    pending.current=true;setBusy(true);setError('');setNotice('');
    try{onUpdate(await api('recipes/refresh',{slot}));setNotice('Обновлено из Google.');}
    catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}
  }
  const words=useMemo(()=>recipeSearchWords(query),[query]);
  const normalized=words.length>0;
  const entries=useMemo(()=>cards.map((card,i)=>({card,id:recipeCardId(slot,card,i)})),[cards,slot]);
  const legacy=slot==='kitchen'&&source.sheets&&/^kitchen-\d+$/.test(openId)?Number(openId.slice(8)):null;
  const selected=entries.find(entry=>entry.id===openId||(legacy!==null&&entry.card.legacy?.includes(legacy)));
  const sheet=normalized?'all':sheetFilter||String(selected?.card.sheetId??source.sheets?.[0]?.id??'all');
  const matches=useMemo(()=>{
    const index=words.length?recipeSearchIndex(cards):null;
    return entries.filter(({card},i)=>(sheet==='all'||String(card.sheetId)===sheet)&&(!index||words.every(word=>index[i].includes(word))));
  },[cards,entries,sheet,words]);
  const visible=matches.slice(0,limit);
  if(selected&&matches.includes(selected)&&!visible.includes(selected))visible.push(selected);
  const original=new URL(url);
  if(source.sheets&&sheet!=='all'){original.searchParams.set('gid',sheet);original.hash='gid='+sheet;}
  return <section className="drive-book" aria-label={recipeSections[slot]}>
    <header><span className="recipe-mark"><Icon size={20}/></span><div><strong>Карточек · {cards.length}</strong>
      <small>Проверено <time dateTime={new Date(checkedAt).toISOString()}>{checkedDate.format(checkedAt)} МСК</time></small></div>
      <div className="drive-actions"><a href={original.href} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer"><ExternalLink size={16}/>Открыть в Google</a>
        <DriveRefresh label={'Обновить техкарты · '+recipeSections[slot]} disabled={busy} aria-busy={busy} onClick={refresh}/></div></header>
    {source.sheets&&!normalized&&<label className="kitchen-sheet"><span>Лист кухни</span><Select aria-label="Лист кухни" value={sheet} onChange={event=>{setSheetFilter(event.target.value);setLimit(40);}}>
      <option value="all">Все листы</option>{source.sheets.map(tab=><option key={tab.id} value={tab.id}>{tab.title}</option>)}
    </Select></label>}
    {(busy||notice)&&<p role="status">{busy?'Проверяем изменения в Google…':notice}</p>}
    {error&&<FormError message={error}/>}
    <details className="recipe-photo-help"><summary>Как добавить фото в техкарту</summary>
      <p>{slot==='kitchen'?'В Google Таблицах выберите свободную ячейку рядом с названием блюда в той же строке. В меню «Вставка» выберите «Изображение», затем «Вставить изображение в ячейку». Если строки перенесли, обновите техкарты перед переходом.':'В Google Документах установите курсор под названием блюда или напитка. В меню «Вставка» выберите «Изображение».'} Фото сохранится в оригинале. Для вставки нужно право редактора этого файла в Google.</p>
    </details>
    {openId&&!selected&&<p role="status">Карточка по этой ссылке больше не найдена.</p>}
    {matches.length?<div className="drive-cards">{visible.map(entry=><RecipeCard key={entry.id+'-'+entry.card.title} card={entry.card} source={source} selected={selected===entry}/>)}</div>:<p>{query?'По этому запросу ничего не найдено.':'В источнике пока нет техкарт.'}</p>}
    {visible.length<matches.length&&<button type="button" className="button secondary recipe-more" onClick={()=>setLimit(n=>n+40)}>Показать ещё</button>}
  </section>;
}
export default function RecipeCatalog({route,viewer}){
  const permitted=recipeDepartment(viewer);
  if(permitted==='none')return <Empty icon={BookOpen} title="Для вашей должности техкарты недоступны" action={<button className="text-button" onClick={()=>goto(viewer.active_format==='fest'?'overview':'materials')}>Назад</button>}/>;
  return <RecipeCatalogView key={[viewer.id,viewer.active_format,viewer.is_owner,permitted,route.region||''].join('/')} route={route} viewer={viewer}/>;
}
function RecipeCatalogView({route,viewer}){
  const [query,setQuery]=useState(route.q||''),[data,setData]=useState(null),[error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const title=Object.hasOwn(recipeSections,route.region)?recipeSections[route.region]:'';
  const knownId=!route.id||(route.id.startsWith(route.region+'-')&&/^(?:(?:moscow|kmv)-\d+|kitchen-\d+(?:-\d+)?)$/.test(route.id));
  useEffect(()=>{
    if(!title||!knownId)return;
    const controller=new AbortController();
    api('recipes/drive?section='+route.region,undefined,controller.signal).then(result=>{if(!controller.signal.aborted){setData(result);setError('');}})
      .catch(e=>{if(!controller.signal.aborted){if([401,403,409].includes(e.status))setData(null);setError(e.message);}});
    return ()=>controller.abort();
  },[route.region,revision,title,knownId]);
  useEffect(()=>setQuery(route.q||''),[route.q,route.id]);
  function update(source){setData(old=>({...old,sources:old.sources.map(item=>item.slot===source.slot?source:item)}));}
  return <><button type="button" className="archive-back" onClick={()=>title?gotoRecipes():goto(viewer.active_format==='fest'?'overview':'materials')}><ChevronLeft size={17}/>{title?'Все техкарты':viewer.active_format==='fest'?'Окта-Фест':'Материалы'}</button>
    <div className="recipe-title"><h1>{title?'Техкарты · '+title:'Все техкарты'}</h1></div>
    <label className="search-box recipe-drive-search"><Search size={18} aria-hidden="true"/><input type="search" aria-label="Поиск по техкартам" placeholder="Найти по названию блюда или напитка" maxLength={150} value={query} onChange={e=>setQuery(e.target.value)}/></label>
    {title?<>
      {!knownId?<Empty icon={BookOpen} title="Техкарта удалена"/>:<>
        {error&&<><FormError message={error}/><button type="button" className="text-button" onClick={()=>setRevision(n=>n+1)}>Попробовать ещё раз</button></>}
        {!data&&!error&&<p role="status">Открываем техкарты…</p>}
        {data&&!data.sources.length&&<Empty icon={BookOpen} title="Источники пока не подключены"/>}
        {data?.sources.map(source=><RecipeSource key={source.slot+'/'+route.id} source={source} query={query} openId={route.id} onUpdate={update}/>)}
        {query.trim()&&<RecipeDirectory viewer={viewer} query={query} except={route.region}/>}
      </>}</>:<RecipeDirectory viewer={viewer} query={query}/>}
    {!title&&viewer.is_owner===true&&<OwnerConnection onSave={()=>setRevision(n=>n+1)}/>}
  </>;
}
