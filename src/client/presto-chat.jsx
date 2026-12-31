import React,{useEffect,useRef,useState} from 'react';
import {ArrowUp,MessageCircle,Paperclip} from 'lucide-react';
import {Dialog,Field,FormError,Select} from './ui.jsx';
import {DateInput} from './date-input.jsx';
import {displayDate} from './date-value.js';
import {apiWithTimeout} from './api.js';
import {cafeDay,validDay} from '../shared.js';
import {keyOf,productIntent,productMatches} from '../presto-products.js';
import {ProductAnswer} from './presto-answer.jsx';

const names={kmv:'КМВ',msk:'Москва'};
const examples=['Все закупки','Закупки молока','Цена латте','Состав латте','Измени цену латте на 320 ₽','Замени молоко на овсяное молоко 200 мл в латте'];
const fileHints={purchases:'Дата, Поставщик, Товар, Ед. изм., Количество, Цена',recipes:'Блюдо, Ингредиент, Количество, Ед. изм.'};
const empty='Выберите кабинет в «Saby Presto» и подключите его.';
const rangeDefault=()=>({from:cafeDay(Date.now()-6*86400000),to:cafeDay()});

export default function PrestoChat(){
  const [open,setOpen]=useState(false);
  return <>
    <button className="button primary" type="button" onClick={()=>setOpen(true)}><MessageCircle size={18}/>Чат Presto</button>
    {open&&<Conversation close={()=>setOpen(false)}/>}
  </>;
}

function Conversation({close}){
  const [region,setRegion]=useState('kmv'),[accounts,setAccounts]=useState(null);
  const [scope,setScope]=useState({}),[files,setFiles]=useState({}),[range,setRange]=useState(rangeDefault);
  const [turn,setTurn]=useState(null),[prompt,setPrompt]=useState(''),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[version,setVersion]=useState(0);
  const active=useRef(null),input=useRef(null),answer=useRef(null),options=useRef(null);
  function reset(){
    active.current?.abort?.();active.current=null;
    setTurn(null);setBusy(false);setError('');setVersion(v=>v+1);
  }
  function changeRegion(next){
    if(region===next)return;
    reset();setRegion(next);setPrompt('');setScope({});setFiles({});
  }
  function fill(text){setPrompt(text);input.current?.focus();}
  async function perform(task){
    if(active.current)return;
    const job={};
    active.current=job;setBusy(true);setError('');
    const current=()=>active.current===job;
    async function read(body){
      if(!current())throw Error();
      const request=apiWithTimeout('owner-presto',body,32000);
      job.abort=request.abort;
      const result=await request.result;
      if(!current())throw Error();
      return result;
    }
    try{await task(read,current);}
    catch(e){if(current()&&!e.cancelled){setTurn(null);setError(e.message||'Запрос не выполнен.');}}
    finally{if(current()){active.current=null;setBusy(false);}}
  }
  function checkStatus(){
    perform(async read=>setAccounts((await read({action:'status'})).accounts));
  }
  useEffect(()=>{
    checkStatus();
    return ()=>{active.current?.abort?.();active.current=null;};
  },[]);
  useEffect(()=>{
    if(!turn&&!error)return;
    const element=answer.current,panel=element?.closest('.dialog');
    if(panel&&element.getBoundingClientRect().bottom>panel.getBoundingClientRect().bottom)
      element.scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  },[turn,error]);
  function importFile(file,kind){
    if(!file||busy)return;
    reset();
    setFiles(prev=>({...prev,[kind]:null}));
    perform(async(read,current)=>{
      const status=await read({action:'status'});
      setAccounts(status.accounts);
      if(accounts&&accounts[region]!==status.accounts[region]){
        setScope({});setFiles({});
        throw Error('Кабинет изменился. Заново выберите источник и точку.');
      }
      const {readPrestoSheet}=await import('./presto-sheets.js');
      const items=await readPrestoSheet(file,kind);
      if(current())setFiles(prev=>({...prev,[kind]:{items,revision:status.accounts[region]}}));
    });
  }
  function ask(value,context=scope,verify=null){
    if(busy)return;
    let intent;
    try{intent=typeof value==='string'?{...productIntent(value,region,turn?.intent),question:value.trim()}:value;}
    catch(e){setError(e.message);setTurn(null);return;}
    const {region:zone,kind,query}=intent,same=region===zone;
    const source=same?files:{};
    let dates=range;
    if(intent.period){
      const offset=intent.period==='вчера'?1:0;
      const days=intent.period==='неделю'?7:Number(intent.period.match(/\d+/)?.[0]??1);
      if(!days){setTurn(null);setError('Проверьте период закупок.');return;}
      const until=Date.now()-offset*86400000;
      dates={from:cafeDay(until-(days-1)*86400000),to:cafeDay(until)};
      setRange(dates);
    }
    if(!same){changeRegion(zone);context={};}
    reset();setPrompt('');options.current.open=false;
    perform(async(read,current)=>{
      const {accounts:fresh}=await read({action:'status'});
      setAccounts(fresh);
      const revision=fresh[zone];
      if((accounts&&accounts[zone]!==revision)||Object.values(source).some(f=>f&&f.revision!==revision)){
        setFiles({});setScope({});
        throw Error('Кабинет изменился. Заново выберите источник и точку.');
      }
      const fetchReport=(action,fields)=>read({action,region:zone,revision,...fields});
      const show=data=>setTurn({intent,city:names[zone],range:dates,...data});
      async function purchases(term){
        if(!validDay(dates.from)||!validDay(dates.to)||dates.from>dates.to||dates.to>cafeDay())throw Error('Проверьте даты закупок.');
        if(source.purchases){
          const items=source.purchases.items.filter(p=>p.day>=dates.from&&p.day<=dates.to&&productMatches(p.name+' '+p.supplier,term));
          return {items,file:true};
        }
        if(!revision)throw Error('Для закупок загрузите таблицу или подключите кабинет в «Saby Presto».');
        if(Date.parse(dates.to)-Date.parse(dates.from)>30*86400000)throw Error('Для УПД выберите период до 31 дня включительно.');
        const {report,points}=await fetchReport('purchases',{query:term,...dates});
        return {...report,points};
      }
      if(kind==='purchases'){
        const report=await purchases(query);
        report.items.sort((a,b)=>b.day.localeCompare(a.day));
        show({report});return;
      }
      if(kind==='recipe'){
        const cards=source.recipes?{items:source.recipes.items.filter(c=>productMatches(c.title,query)),file:true}
          :(await fetchReport('recipes',{query})).report;
        let costs={items:[]},warning='';
        if(cards.items.length&&(revision||source.purchases)){
          try{costs=await purchases('');}
          catch(e){
            if(!current()||[401,403,409].includes(e.status))throw e;
            warning=e.message;
          }
        }
        let targets=costs.points||[];
        if(revision&&intent.replace&&cards.items.length&&!targets.length){
          try{targets=(await fetchReport('points')).points;}
          catch(e){
            if(!current()||[401,403,409].includes(e.status))throw e;
            warning=[warning,e.message].filter(Boolean).join(' ');
          }
        }
        const point=targets.length===1?targets[0]:targets.find(p=>p.id===context.point?.id);
        if(current())show({report:cards,costs,warning,targets,point});
        return;
      }
      if(!revision)throw Error(empty);
      let {point,priceListId}=context;
      if(!point){
        const {points}=await fetchReport('points');
        if(points.length!==1){show({choices:points});return;}
        point=points[0];
      }
      if(!point.prices.length)throw Error('У этой точки нет опубликованных прайсов.');
      if(!priceListId){
        if(point.prices.length!==1){show({chooseList:point});return;}
        priceListId=point.prices[0];
      }
      const {report,checkedAt,points}=await fetchReport('findPrice',{pointId:point.id,priceListId,query});
      const latest=points.find(p=>p.id===point.id);
      if(!latest)throw Error('Точка больше недоступна.');
      setScope({point:latest,priceListId});
      show({point:latest,priceListId,checkedAt,report,verify});
    });
  }
  const sources=Object.keys(fileHints);
  const field=(k,label)=><DateInput label={label} value={range[k]} max={cafeDay()} disabled={busy} required
    onChange={v=>{reset();setRange({...range,[k]:v});}}/>;
  const point=scope.point;
  return <Dialog title="Чат Presto" onClose={close} className="presto-dialog product-chat">
    <div className="presto-tabs" aria-label="Регион">
      {Object.entries(names).map(([id,name])=><button type="button" key={id} disabled={!accounts&&busy} onClick={()=>changeRegion(id)} aria-pressed={region===id}>
        <strong>{name}</strong><span>{!accounts?(busy?'Проверка…':'Не проверено'):accounts[id]?'Подключено':'Без подключения'}</span>
      </button>)}
    </div>
    {!accounts&&!busy&&<button type="button" className="button secondary" onClick={checkStatus}>Повторить проверку</button>}
    <form className="presto-stack" onInvalid={()=>{options.current.open=true;}} onSubmit={e=>{e.preventDefault();ask(prompt);}}>
      {point&&<div className="presto-row"><b>{point.name} · Прайс №{scope.priceListId}</b>
        <button type="button" className="button secondary" onClick={()=>{reset();setScope({});}}>Сменить точку</button></div>}
      <details className="product-options" ref={options}>
        <summary><Paperclip size={16}/> Закупки · {displayDate(range.from)} — {displayDate(range.to)}{files.recipes||files.purchases?' · Excel':' · Файлы'}</summary>
        <div className="presto-stack">
          <div className="product-dates">{field('from','С даты')}{field('to','По дату')}</div>
          <p>До 31 дня для УПД. Можно загрузить свои таблицы за весь период. Один лист XLSX на регион до 5 МБ и 10 000 строк, только значения. При смене региона и закрытии чата файлы удалятся из чата.</p>
          {sources.map(k=><div key={k} className="presto-stack">
            <b>{k==='purchases'?'Закупки, ₽ за единицу с НДС':'Состав на порцию'} · {names[region]}</b>
            <p>{fileHints[k]}</p>
            {files[k]?<button type="button" className="button secondary" disabled={busy} onClick={()=>{reset();setFiles({...files,[k]:null});}}>Убрать таблицу · {files[k].items.length}</button>
              :<input type="file" accept=".xlsx" disabled={busy} aria-label={k==='purchases'?'Таблица закупок':'Таблица составов'} onChange={e=>{importFile(e.target.files[0],k);e.target.value='';}}/>}
          </div>)}
        </div>
      </details>
      {!turn&&!busy&&<>
        <p>Спросите о цене, закупках или составе. Правки из черновика сохраните в Saby.</p>
        <div className="product-examples">{examples.map(text=><button type="button" key={text} onClick={()=>fill(text)}>{text}</button>)}</div>
      </>}
      <div ref={answer} className="product-turn" aria-live="polite">
        {turn&&<>
          <p className="product-question">{turn.intent.question}</p>
          <small>{turn.city} · Только для вас</small>
          {turn.choices?<Field label="Для какой точки показать цену?"><Select value="" onChange={e=>ask(turn.intent,{point:turn.choices.find(p=>p.id===Number(e.target.value))})}>
            <option value="" disabled>Выберите точку</option>{turn.choices.map(p=><option key={p.id} value={p.id}>{p.name} · №{p.id}</option>)}
          </Select></Field>:turn.chooseList?<Field label={turn.chooseList.name+' · Выберите прайс'}><Select value="" onChange={e=>ask(turn.intent,{point:turn.chooseList,priceListId:Number(e.target.value)})}>
            <option value="" disabled>Выберите прайс</option>{turn.chooseList.prices.map(id=><option key={id} value={id}>Прайс №{id}</option>)}
          </Select></Field>:<ProductAnswer key={version} data={turn} fill={fill} selectName={name=>setTurn(t=>({...t,intent:{...t.intent,query:keyOf(name)}}))}
            refresh={verify=>ask(turn.intent,scope,verify)}/>}
        </>}
        {busy&&<div role="status">Проверяю данные…</div>}
        <FormError message={error}/>
      </div>
      <div className="product-compose">
        <textarea value={prompt} ref={input} rows={2} placeholder="Например, цена латте в Москве" aria-label="Сообщение для Presto"
          autoComplete="off" maxLength={280} onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{
            if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if(prompt.trim())e.currentTarget.form.requestSubmit();}
          }}/>
        <button className="button primary" aria-label="Отправить в чат Presto" disabled={busy||!prompt.trim()}><ArrowUp size={21}/></button>
      </div>
    </form>
  </Dialog>;
}
