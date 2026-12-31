import React,{useEffect,useRef,useState} from 'react';
import {Coffee,RefreshCw,ExternalLink} from 'lucide-react';
import {Dialog,Field,FormError,Select} from './ui.jsx';
import {DateInput} from './date-input.jsx';
import {displayDate} from './date-value.js';
import {apiWithTimeout} from './api.js';
import {cafeDay} from '../shared.js';

const regions={kmv:'КМВ',msk:'Москва'};
const reports={sales:'Продажи и возвраты',menu:'Меню и остатки',stop:'Стоп-лист',order:'Заказ доставки'};
const money=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'});
const rub=n=>money.format(n/100);
const time=ms=>new Date(ms).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
const selectOptions=items=>Object.entries(items).map(([id,name])=><option key={id} value={id}>{name}</option>);

export default function OwnerPresto(){
  const [open,setOpen]=useState(false);
  return <>
    <button className="button secondary" type="button" onClick={()=>setOpen(true)}><Coffee size={18}/>Saby Presto</button>
    {open&&<Cabinets close={()=>setOpen(false)}/>}
  </>;
}

function Cabinets({close}){
  const [accounts,setAccounts]=useState(null),[region,select]=useState('kmv');
  const [error,setError]=useState(''),[loading,reload]=useState(0),[saving,setSaving]=useState(false);
  useEffect(()=>{
    const request=apiWithTimeout('owner-presto',{action:'status'});
    request.result.then(data=>setAccounts(data.accounts)).catch(e=>{if(!e.cancelled)setError(e.message);});
    return request.abort;
  },[loading]);
  return <Dialog title="Saby Presto" onClose={close} busy={saving} className="presto-dialog">
    {!accounts?error?<><FormError message={error}/><button className="button secondary" onClick={()=>{setError('');reload(n=>n+1);}}>Повторить</button></>:<p role="status">Загружаем кабинеты…</p>:<>
      <div className="presto-tabs" role="group" aria-label="Кабинет">
        {Object.entries(regions).map(([id,name])=><button type="button" key={id} disabled={saving} aria-pressed={id===region} onClick={()=>select(id)}>
          <strong>{name}</strong><span>{accounts[id]?'Сохранено':'Не подключено'}</span>
        </button>)}
      </div>
      <Cabinet key={region} region={region} revision={accounts[region]} onSave={revision=>setAccounts(a=>({...a,[region]:revision}))} setSaving={setSaving}/>
    </>}
    <footer><a href="https://presto.saby.ru/" target="_blank" rel="noopener noreferrer">Открыть кассу Presto <ExternalLink size={15}/></a>
      <span>Для остальных операций войдите в Saby и сверьте кабинет и точку.</span></footer>
  </Dialog>;
}

function Cabinet({region,revision,onSave,setSaving}){
  const active=useRef(null),panel=useRef(null),cursors=useRef([]);
  const [mode,setMode]=useState(revision?'read':'edit'),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [points,setPoints]=useState([]),[pointId,setPoint]=useState(0),[checked,setChecked]=useState(0);
  const [kind,setKind]=useState('sales'),[price,setPrice]=useState(0),[day,setDay]=useState(cafeDay);
  const [result,setResult]=useState(null),[orderId,setOrderId]=useState('');
  const point=points.find(p=>p.id===pointId);
  const name=regions[region];
  function clear(){setResult(null);setError('');}
  function choose(p){clear();setOrderId('');setPoint(p?.id||0);setPrice(p?.prices[0]||0);}
  function view(next){clear();setMode(next);}
  async function send(action,fields={}){
    if(active.current)return;
    const setting=action==='connect'||action==='disconnect',write=setting||action==='updateOrder';
    clear();setBusy(action);
    if(write)setSaving(true);
    const request=apiWithTimeout('owner-presto',{action,region,revision,...fields},32000);
    active.current=request;
    try{
      const data=await request.result;
      if(active.current!==request)return;
      if(setting){
        onSave(data.revision);
        setMode(data.revision?'read':'edit');
      }
      setChecked(data.checkedAt||0);
      setPoints(data.points||[]);
      if(data.report)setResult(data.report);
      else choose(data.points?.find(p=>!write&&p.id===pointId)||data.points?.[0]);
    }catch(e){
      if(active.current!==request||e.cancelled)return;
      if(e.status===409||action==='points'){setChecked(0);setPoints([]);choose(null);}
      setError(action==='updateOrder'&&!e.status?'Нет подтверждения от Saby. Сверьте заказ перед новой правкой.':e.message);
    }finally{
      if(active.current===request){active.current=null;setBusy('');if(write)setSaving(false);}
    }
  }
  useEffect(()=>{
    if(revision)send('points');
    return ()=>{active.current?.abort();active.current=null;};
  },[]);
  useEffect(()=>{
    if(!result&&!error)return;
    const element=panel.current?.querySelector(error?'.form-error':'.presto-summary');
    if(!element)return;
    const dialog=element.closest('.dialog');
    if(dialog&&element.getBoundingClientRect().bottom>dialog.getBoundingClientRect().bottom){
      const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      element.scrollIntoView({block:error?'nearest':'start',behavior:reduced?'instant':'smooth'});
    }
  },[result,error]);
  function connect(e){
    e.preventDefault();
    const form=e.currentTarget,clientId=form.elements.connection.value.trim(),secret=form.elements.protectedKey.value.trim();
    form.elements.protectedKey.value='';
    send('connect',{clientId,secret,confirm:!!revision});
  }
  function report(page=0){
    if(kind==='order')return send('order',{pointId,externalId:orderId.trim()});
    if(!page)cursors.current=[];
    if(kind==='menu'&&page>39&&page===result?.page+1)cursors.current[page]=result.position;
    send(kind,{pointId,...(kind==='sales'?{day}:{page}),...(kind==='menu'?{priceListId:price,position:cursors.current[page]}:{})});
  }
  return <div ref={panel} className="presto-stack" aria-busy={!!busy}>
    {mode==='edit'?<form className="presto-stack" autoComplete="off" onSubmit={connect}>
      <h3>{revision?'Заменить подключение':'Подключить кабинет'} · {name}</h3>
      <Field label="ID подключения"><input required inputMode="numeric" name="connection" pattern="[0-9]{1,32}" maxLength={32} autoComplete="off" disabled={!!busy}/></Field>
      <Field label="Защищённый ключ"><input required type="password" name="protectedKey" autoComplete="new-password" spellCheck={false} minLength={8} maxLength={512} disabled={!!busy}/></Field>
      <p className="muted">Используйте новый ключ из <a href="https://saby.ru/help/integration/api/auth/settings" target="_blank" rel="noopener noreferrer">настроек подключения Saby</a>. Доступ проверим по списку точек.</p>
      <button className="button primary" disabled={!!busy}>{busy?'Проверяем…':revision?'Проверить и заменить':'Проверить и подключить'}</button>
      {revision&&<button type="button" className="button secondary" disabled={!!busy} onClick={()=>view('read')}>Отмена</button>}
    </form>:mode==='remove'?<>
      <h3>Отключить кабинет «{name}»?</h3>
      <p>Okta-Desk удалит сохранённое подключение. Сам ключ останется действующим в Saby.</p>
      <button className="button secondary" disabled={!!busy} onClick={()=>view('read')}>Отмена</button>
      <button className="button presto-remove" disabled={!!busy} onClick={()=>send('disconnect',{confirm:true})}>{busy?'Отключаем…':'Отключить кабинет'}</button>
    </>:<>
      <div className="presto-row">
        <span role="status">{busy==='points'?'Запрашиваем точки…':checked?'Проверено в '+time(checked)+' МСК':'Нет данных о точках'}</span>
        <button className="button secondary" type="button" disabled={!!busy} onClick={()=>send('points')}><RefreshCw size={16}/> {checked?'Обновить':'Повторить'}</button>
      </div>
      {point&&<form className="presto-stack" onSubmit={e=>{e.preventDefault();report();}} onInput={clear}>
        <Field label="Точка продаж"><Select value={pointId} disabled={!!busy} onChange={e=>choose(points.find(p=>p.id===Number(e.target.value)))}>
          {points.map(p=><option key={p.id} value={p.id}>{p.name} · №{p.id}</option>)}
        </Select></Field>
        <Field label="Данные Presto"><Select value={kind} disabled={!!busy} onChange={e=>{clear();setOrderId('');setKind(e.target.value);}}>{selectOptions(reports)}</Select></Field>
        {kind==='order'&&<Field label="UUID заказа доставки"><input value={orderId} maxLength={36} required autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={!!busy} onChange={e=>{clear();setOrderId(e.target.value);}}/></Field>}
        {kind==='sales'&&<DateInput label="Дата по Москве" value={day} max={cafeDay()} onChange={d=>{clear();setDay(d);}} required disabled={!!busy}/>}
        {kind==='menu'&&(point.prices.length?<Field label="Прайс-лист"><Select value={price} disabled={!!busy} onChange={e=>{clear();setPrice(Number(e.target.value));}}>
          {point.prices.map(id=><option key={id} value={id}>Прайс №{id}</option>)}
        </Select></Field>:<p>Для этой точки Saby не вернул прайс-листы. Проверьте публикацию меню.</p>)}
        <button className="button primary" disabled={!!busy||kind==='menu'&&!price}>{busy==='updateOrder'?'Сохраняем и сверяем…':busy===kind?'Получаем данные…':kind==='order'?'Открыть заказ':'Показать отчёт'}</button>
      </form>}
      {result&&point&&kind==='order'&&<DeliveryEditor data={result} caption={name+' · '+point.name+' · №'+point.id}
        save={fields=>send('updateOrder',{pointId,externalId:orderId.trim(),...fields})}/>}
      {result&&point&&kind!=='order'&&<Report data={result} kind={kind} caption={name+' · '+point.name+' · №'+point.id} page={report}/>}
    </>}
    <FormError message={error}/>
    {point&&mode==='read'&&<details className="presto-office">
      <summary>Другие изменения в Saby</summary>
      <p>Проверьте кабинет «{name}» и выберите точку «{point.name}» №{point.id}. Saby откроется под вашим текущим логином.</p>
      <a href="https://resto.saby.ru/" target="_blank" rel="noopener noreferrer">Открыть офис Presto <ExternalLink size={15}/></a>
      <p>Для смены цены проверьте, где действует меню. В кассе откройте «Стоп-лист» и проверьте список точек. После сохранения заново запросите данные.</p>
    </details>}
    {mode==='read'&&<div className="presto-links">
      <button type="button" disabled={!!busy} onClick={()=>view('edit')}>Заменить ключ</button>
      <button type="button" disabled={!!busy} onClick={()=>view('remove')}>Отключить</button>
    </div>}
  </div>;
}

function Report({data,kind,caption,page}){
  return <section className="presto-summary" aria-live="polite">
    <strong>{reports[kind]}{data.day?' · '+displayDate(data.day):''}</strong>
    <p>{caption}</p>
    {kind==='sales'?<>
      {!data.groups.length&&<p>За день продаж нет.</p>}
      {data.groups.map((g,i)=><div key={i}>
        {data.groups.length>1&&<strong>{g.label}</strong>}
        <div className="presto-total">Продажи за вычетом возвратов<b>{rub(g.net)}</b></div>
        <div className="presto-row"><span>Продажи · {g.count}</span><b>{rub(g.gross)}</b></div>
        <div className="presto-row"><span>Возвраты · {g.refunds}</span><b>{rub(g.returned)}</b></div>
        {g.count>0&&<div className="presto-row"><span>Средняя продажа</span><b>{rub(Math.round(g.gross/g.count))}</b></div>}
        <div className="presto-row"><span>Удалённые продажи</span><b>{g.deleted}</b></div>
      </div>)}
      {data.duplicates>0&&<p>Повторные записи исключены · {data.duplicates}</p>}
      <p className="muted">Оперативные данные по заказам. Для кассовой сверки откройте «Выручку» в Presto.</p>
    </>:<>
      {!data.items.length&&<p>{data.page?'Больше позиций нет.':kind==='menu'?'В прайсе нет позиций.':'Стоп-лист пуст.'}</p>}
      {data.items.map((row,i)=><div className="presto-item" key={i}>
        <strong>{row.name}</strong>
        {!row.folder&&<span>{row.price!=null&&rub(row.price)+' · '}{kind==='stop'?'Доступно':'Остаток'} {row.balance??'нет данных'} {row.unit}</span>}
      </div>)}
      {(data.next||data.page>0)&&<div className="presto-row">
        <button className="button secondary" disabled={!data.page} onClick={()=>page(data.page-1)}>Назад</button>
        <span>{data.page+1}</span>
        <button className="button secondary" disabled={!data.next} onClick={()=>page(data.page+1)}>Далее</button>
      </div>}
    </>}
  </section>;
}

function DeliveryEditor({data,caption,save}){
  const [comment,setComment]=useState(data.comment),[persons,setPersons]=useState(String(data.persons??''));
  const [review,confirm]=useState(false);
  const count=data.persons===null?null:Number(persons);
  const changed=comment!==data.comment||count!==data.persons;
  return <section className="presto-summary">
    <strong>Заказ №{data.number} · {data.datetime}</strong>
    <p>{caption}</p>
    {data.verified&&!changed&&<p role="status">Изменения сверены с Saby</p>}
    {data.editable===false?<>
      <p>Примечание · {data.comment||'Без текста'}</p>
      {data.persons!==null&&<p>Приборы · {data.persons}</p>}
      <p>В этом ответе нет версии для безопасной записи. Отредактируйте заказ в Presto.</p>
    </>:review?<>
      <h3>Сохранить в Saby?</h3>
      {comment!==data.comment&&<p>Примечание<br/>{data.comment||'Без текста'} → {comment||'Без текста'}</p>}
      {count!==data.persons&&<p>Приборы · {data.persons} → {count}</p>}
      <button type="button" className="button secondary" onClick={()=>confirm(false)}>Вернуться</button>
      <button type="button" className="button primary" onClick={()=>save({comment,persons:count,version:data.version,confirm:true})}>Сохранить в Saby</button>
    </>:<form className="presto-stack" onSubmit={e=>{e.preventDefault();if(changed)confirm(true);}}>
      <Field label="Примечание"><textarea rows={3} spellCheck={false} autoCorrect="off" value={comment} autoComplete="off" maxLength={500} onChange={e=>setComment(e.target.value)}/></Field>
      <p className="muted">Не указывайте в примечании личные данные гостей.</p>
      {data.persons!==null&&<Field label="Количество приборов"><input type="number" value={persons} min={0} max={999} step={1} required onChange={e=>setPersons(e.target.value)}/></Field>}
      <button className="button primary" disabled={!changed}>Проверить изменения</button>
    </form>}
  </section>;
}
