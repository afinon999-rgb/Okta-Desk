import React,{useEffect,useRef,useState} from 'react';
import {BookOpen,ChevronLeft,Coffee,ExternalLink,FileUp,RefreshCw,Search,Utensils} from 'lucide-react';
import {recipeRegions} from '../shared.js';
import {scheduleRecipeArea} from '../roles.js';
import {recipeSourceUrl} from '../recipe-source.js';
import {api,Empty,FormError,IconButton} from './ui.jsx';
import {RecipeRegions} from './views.jsx';
import {goto,gotoRecipes} from './navigation.js';
import {isDeskAndroid} from './android-notice-setup.jsx';

const sourceNames={moscow:'Бар · Москва',kmv:'Бар · КМВ',kitchen:'Кухня · меню'};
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
    <p>Загрузите закрытый файл техкарт. Для обновления из Google загрузите JSON-ключ сервисного аккаунта с правом читателя этих трёх файлов.</p>
    <label className="recipe-import"><FileUp size={18}/>{busy?'Сохраняем…':'Выбрать файл подключения'}<input type="file" accept=".json,application/json" disabled={busy} onChange={select}/></label>
    {error&&<FormError message={error}/>}
  </details>;
}
function RecipeCard({card,source,selected}){
  const [expanded,setExpanded]=useState(selected);
  const url=recipeSourceUrl(source,card);
  useEffect(()=>{if(selected)setExpanded(true);},[selected]);
  return <details open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary><span>{card.section&&card.section!==card.title&&<small>{card.section}</small>}<strong>{card.title}</strong></span></summary>
    {expanded&&<div>{card.lines.map((line,i)=><p key={i}>{line}</p>)}
      {url&&<a className="recipe-original" href={url} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer"><ExternalLink size={16}/>Открыть эту техкарту в Google</a>}
    </div>}
  </details>;
}
function RecipeSource({source,query,openId,onUpdate}){
  const {slot,cards,url,checkedAt}=source;
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const pending=useRef(false),Icon=slot==='kitchen'?Utensils:Coffee;
  async function refresh(){
    if(pending.current)return;
    pending.current=true;setBusy(true);setError('');setNotice('');
    try{onUpdate(await api('recipes/refresh',{slot}));setNotice('Обновлено из Google.');}
    catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}
  }
  const normalized=query.trim().toLocaleLowerCase('ru');
  const matches=cards.map((card,i)=>({card,id:slot+'-'+i})).filter(({card})=>!normalized||
    [card.title,card.section,...card.lines].some(value=>value.toLocaleLowerCase('ru').includes(normalized)));
  return <section className="drive-book" aria-label={sourceNames[slot]}>
    <header><span className="recipe-mark"><Icon size={20}/></span><div><h2>{sourceNames[slot]}</h2>
      <small>Проверено <time dateTime={new Date(checkedAt).toISOString()}>{checkedDate.format(checkedAt)} МСК</time></small></div>
      <div className="drive-actions"><a href={url} target={isDeskAndroid()?'_self':'_blank'} rel="noopener noreferrer"><ExternalLink size={16}/>Открыть в Google</a>
        <IconButton icon={RefreshCw} className="drive-refresh" label={'Обновить техкарты · '+sourceNames[slot]} disabled={busy} aria-busy={busy} onClick={refresh}/></div></header>
    {(busy||notice)&&<p role="status">{busy?'Проверяем изменения в Google…':notice}</p>}
    {error&&<FormError message={error}/>}
    <details className="recipe-photo-help"><summary>Как добавить фото в техкарту</summary>
      <p>{slot==='kitchen'?'В Google Таблицах выберите свободную ячейку рядом с названием блюда в той же строке. В меню «Вставка» выберите «Изображение», затем «Вставить изображение в ячейку». Если строки перенесли, обновите техкарты перед переходом.':'В Google Документах установите курсор под названием блюда или напитка. В меню «Вставка» выберите «Изображение».'} Фото сохранится в оригинале. Для вставки нужно право редактора этого файла в Google.</p>
    </details>
    {matches.length?<div className="drive-cards">{matches.map(({card,id})=><RecipeCard key={id+'-'+card.title} card={card} source={source} selected={openId===id}/>)}</div>:<p>{query?'По этому запросу ничего не найдено.':'В источнике пока нет техкарт.'}</p>}
  </section>;
}
export default function RecipeCatalog({route,viewer}){
  const permitted=scheduleRecipeArea(viewer);
  if(permitted==='none')return <Empty icon={BookOpen} title="Для вашей должности техкарты недоступны" action={<button className="text-button" onClick={()=>goto(viewer.active_format==='fest'?'overview':'materials')}>Назад</button>}/>;
  return <RecipeCatalogView key={[viewer.id,viewer.active_format,permitted].join('/')} route={route} viewer={viewer}/>;
}
function RecipeCatalogView({route,viewer}){
  const [query,setQuery]=useState(route.q||''),[data,setData]=useState(null),[error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const title=recipeRegions[route.region];
  const knownId=!route.id||/^(moscow|kmv|kitchen)-\d+$/.test(route.id);
  useEffect(()=>{
    if(!title||!knownId)return;
    let active=true;
    api('recipes/drive?zone='+route.region).then(result=>{if(active){setData(result);setError('');}})
      .catch(e=>{if(active){if([401,403,409].includes(e.status))setData(null);setError(e.message);}});
    return ()=>{active=false;};
  },[route.region,revision,title,knownId]);
  useEffect(()=>{
    if(route.id&&data)document.querySelector('.drive-cards details[open]')?.scrollIntoView?.({block:'nearest'});
  },[data,route.id]);
  function update(source){setData(old=>({...old,sources:old.sources.map(item=>item.slot===source.slot?source:item)}));}
  return <><button type="button" className="archive-back" onClick={()=>title?gotoRecipes():goto(viewer.active_format==='fest'?'overview':'materials')}><ChevronLeft size={17}/>{title?'Все техкарты':viewer.active_format==='fest'?'Окта-Фест':'Материалы'}</button>
    {title?<><div className="recipe-title"><h1>Техкарты · {title}</h1></div>
      {!knownId?<Empty icon={BookOpen} title="Техкарта удалена"/>:<>
        {data?.sources.length>0&&<label className="search-box recipe-drive-search"><Search size={18}/><input aria-label="Поиск по техкартам" placeholder="Найти блюдо, напиток или ингредиент" value={query} onChange={e=>setQuery(e.target.value)}/></label>}
        {error&&<><FormError message={error}/><button type="button" className="text-button" onClick={()=>setRevision(n=>n+1)}>Попробовать ещё раз</button></>}
        {!data&&!error&&<p role="status">Открываем техкарты…</p>}
        {data&&!data.sources.length&&<Empty icon={BookOpen} title="Источники пока не подключены"/>}
        {data?.sources.filter(source=>!['bar','kitchen'].includes(route.area)||(source.slot==='kitchen'?'kitchen':'bar')===route.area)
          .map(source=><RecipeSource key={source.slot} source={source} query={query} openId={route.id} onUpdate={update}/>)}
      </>}</>:<RecipeRegions viewer={viewer}/>}
    {viewer.is_owner&&<OwnerConnection onSave={()=>setRevision(n=>n+1)}/>}
  </>;
}
