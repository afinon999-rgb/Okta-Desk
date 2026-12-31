import React,{useState} from 'react';
import {Download,ExternalLink,RefreshCw} from 'lucide-react';
import {Field,Select,FormError} from './ui.jsx';
import {displayDate} from './date-value.js';
import {cafeDay} from '../shared.js';
import {costCard,keyOf,replacement} from '../presto-products.js';

const rub=value=>value==null?'нет цены':value.toLocaleString('ru-RU',{style:'currency',currency:'RUB'});
const money=n=>n==null?'нет цены':rub(n/100);
const difference=(a,b)=>(b>a?'+':'')+money(b-a);
const dateTime=n=>new Date(n).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
const count=n=>n.toLocaleString('ru-RU',{maximumFractionDigits:8});
const period=r=>displayDate(r.from)+' — '+displayDate(r.to);
const named=p=>p.name+' · №'+p.id;
const source=r=>r.file?'Ваш Excel':r.checked==null?'Закупки не загружены':'Входящие УПД · Проверено '+r.checked+(r.skipped?' · С пропусками '+r.skipped:'');
const limit='Данные неполные. За запрос проверяется до 10 документов. Сократите период или загрузите Excel.';
const smallMoney=v=>v>0&&v<0.005?'< 0,01 ₽':rub(v);

function Draft({kind,rows,children}){
  const [error,setError]=useState('');
  async function save(){
    try{
      const {downloadPrestoDraft}=await import('./presto-sheets.js');
      downloadPrestoDraft(kind,rows.map((r,i)=>[...r,...(i?['Черновик. В Saby не применён',displayDate(cafeDay())]:['Статус','Дата подготовки'])]));
    }catch(e){setError(e.message);}
  }
  return <section className="product-draft">
    <strong>Черновик · В Saby не применён</strong>
    {children}
    <button className="button secondary" type="button" onClick={save}><Download size={17}/>Скачать черновик Excel</button>
    <a target="_blank" rel="noopener noreferrer" href="https://resto.saby.ru/">Открыть офис Presto <ExternalLink size={16}/></a>
    <FormError message={error}/>
  </section>;
}
function Price({data,item,fill,refresh}){
  const {priceListId,report,point,checkedAt,city,intent,verify}=data;
  const target=intent.newPrice,shared=report.shared.map(named);
  const same=verify&&verify.id===item.id&&verify.name===item.name&&verify.code===item.code;
  const unique=report.items.filter(x=>x.id===item.id).length===1&&!report.partial;
  return <>
    <p>{named(point)} · Прайс №{priceListId}</p>
    <div className="presto-total">
      {item.name} {item.unit} · №{item.id}{item.code?' · Код '+item.code:''}
      <b>{money(item.price)}</b>
      Цена меню · {dateTime(checkedAt)} мск
    </div>
    <p>{shared.length>1?'Общий прайс. Изменение может затронуть все эти точки':'Видимая точка прайса'} — {shared.join(', ')}.</p>
    {verify&&<strong>{!same||!unique?'Не удалось однозначно сверить позицию.':item.price===verify.price?'Цена меню совпадает с запрошенной.':'Цена меню отличается от запрошенной.'}</strong>}
    {target!=null&&item.price===target&&!verify&&<p>Эта цена уже стоит в выбранном меню.</p>}
    {target!=null&&item.price!==target&&(!verify||same)&&(item.price==null||!unique?<p>Нет однозначной текущей цены. Уточните прайс или название.</p>:
      <Draft kind="price" rows={[
        ['Регион','Точка','Прайс','ID товара','Код','Наименование','Цена до, ₽','Новая цена, ₽','Разница, ₽','Точки прайса','Сверка, мск'],
        [city,named(point),String(priceListId),String(item.id),item.code,item.name,item.price/100,target/100,(target-item.price)/100,shared.join(', '),dateTime(checkedAt)]
      ]}>
        <b>{money(item.price)} → {money(target)} · {difference(item.price,target)}</b>
        <p>В «Склад → Документы → Из файла» проверьте дату и точки. Для ручного прайса сопоставьте «Новую цену» с нужной колонкой. Не выбирайте основную цену каталога.</p>
      </Draft>)}
    {target==null&&item.price!=null&&<button type="button" className="button secondary" onClick={()=>fill('Измени цену на ')}>Изменить цену</button>}
    <button type="button" className="button secondary" onClick={()=>refresh(verify||(target?{id:item.id,name:item.name,code:item.code,price:target}:null))}>
      <RefreshCw size={16}/>{target?'Сверить цену в Presto':'Обновить цену'}
    </button>
  </>;
}

function Recipe({data,item,fill}){
  const {city,costs,report,warning,range,intent,targets=[]}=data;
  const [target,setTarget]=useState(data.point?.id||0);
  const point=targets.find(p=>p.id===target)||data.point;
  const {lines,title,common,section,checkedAt}=item;
  const {rows,total}=costCard(lines,costs.items,costs.partial);
  const origin=report.file?'Excel · На порцию':(common?'ОктаДеск · Общая кухня':'ОктаДеск · Карта региона')+' · '+dateTime(checkedAt)+' мск';
  const location=point?named(point):city+' · Точка не выбрана';
  let change,after,error;
  if(intent.replace){
    try{
      change=replacement(lines,intent.replace);
      after=costCard(change.lines,costs.items,costs.partial);
    }catch(e){error=e.message;}
  }
  return <>
    <strong>{title}{section?' · '+section:''}</strong>
    <p>{origin}. Версия конкретной точки в Presto не проверена.</p>
    <div className="presto-total">{report.file?'Оценка на порцию':'Оценка по нормам карты'}
      <b>{total==null?'Нет полного расчёта':money(total)}</b>
    </div>
    {rows.map(({line,day,value,reason},i)=><div className="presto-item" key={i}>
      <div className="presto-row"><b>{line}</b><strong>{value==null?'—':smallMoney(value)}</strong></div>
      <span>{reason||'Закупка от '+displayDate(day)}</span>
    </div>)}
    <p>{source(costs)} · {period(range)}. Последние найденные цены с НДС по точному названию, без прочих затрат.</p>
    {warning&&<p>{warning}</p>}
    {costs.partial&&<strong>{limit} Итог не рассчитан.</strong>}
    {change&&targets.length>0&&<Field label="Для какой точки подготовить замену?"><Select value={target} onChange={e=>setTarget(Number(e.target.value))}>
      <option value={0} disabled>Выберите точку</option>
      {targets.map(p=><option key={p.id} value={p.id}>{named(p)}</option>)}
    </Select></Field>}
    {change&&!point&&!targets.length&&<p>Точки Presto не загружены. Доступен только черновик по региону.</p>}
    {change&&(point||!targets.length)&&<Draft kind="recipe" rows={[
      ['Регион','Целевая точка','Блюдо','Раздел','Источник','Было','Предлагается','Расчёт до, ₽','Расчёт после, ₽','Период закупок'],
      [city,location,title,section||'',origin,change.before,change.after,total==null?'—':total/100,after.total==null?'—':after.total/100,period(range)]
    ]}>
      <b>{change.before} → {change.after}</b>
      {change.kept&&<p>Сохранена прежняя норма. Проверьте её для нового ингредиента.</p>}
      <p>{total!=null&&after.total!=null?'По составу '+money(total)+' → '+money(after.total)+' · '+difference(total,after.total):'Не хватает данных для сравнения стоимости.'}</p>
      <p>{location}. В карточке блюда выберите нужную точку и дату новой версии. Проверьте выход, аллергены и утвердите техкарту. Не заменяйте общий состав загрузкой файла.</p>
    </Draft>}
    {error&&<p>{error}</p>}
    <div className="product-examples">{rows.filter(r=>r.part).map(({part},i)=>
      <button key={i} type="button" onClick={()=>fill('Замени '+part.name+' на ')}>Заменить · {part.name}</button>)}</div>
    {!rows.some(r=>r.part)&&<p>Уточните нормы в таблице состава на порцию.</p>}
  </>;
}

export function ProductAnswer({data,fill,refresh,selectName}){
  const {report,intent,range}=data;
  const {items,partial}=report;
  const [index,select]=useState(null),[max,setMax]=useState(25);
  if(intent.kind==='purchases')return <section className="presto-summary">
    <strong>Закупки · {period(range)}</strong>
    <p>{source(report)}. По кабинету, без разбивки по точкам. Цена за единицу с НДС.</p>
    {partial&&<strong>{limit}</strong>}
    {!items.length&&<p>В проверенных строках ничего не найдено.</p>}
    {items.slice(0,max).map((r,i)=><div className="presto-item" key={i}>
      <span>{displayDate(r.day)} · {r.supplier}</span>
      <div className="presto-row"><strong>{r.name}</strong><b>{smallMoney(r.price)}/{r.unit}</b></div>
      <span>Количество · {count(r.quantity)} {r.unit}</span>
    </div>)}
    {max<items.length&&<button type="button" className="button secondary" onClick={()=>setMax(max+25)}>Ещё · {items.length-max}</button>}
  </section>;
  const price=intent.kind==='price';
  const exact=items.length===1&&!partial&&keyOf(items[0].name||items[0].title)===keyOf(intent.query);
  const picked=index??(exact||items.length===1&&!partial&&!intent.replace&&!intent.newPrice?0:null);
  const row=items[picked];
  return <section className="presto-summary">
    {partial&&<strong>Показана только часть позиций. Уточните название.</strong>}
    {!items.length&&<p>{price?'В выбранном прайсе позиция не найдена.':'В доступных картах блюдо не найдено. Можно загрузить состав на порцию из Excel.'}</p>}
    {items.length>0&&(items.length!==1||partial||!exact&&(intent.replace||intent.newPrice))&&<Field label="Уточните позицию"><Select value={picked??''} onChange={e=>{
      const i=Number(e.target.value);select(i);selectName(items[i].title||items[i].name);
    }}>
      <option value="" disabled>Выберите позицию</option>
      {items.map((it,i)=><option value={i} key={i}>{price?named(it)+' · '+money(it.price):it.title+' · '+(it.common?'Кухня':data.city)+' '+(it.section||'')+' №'+(i+1)}</option>)}
    </Select></Field>}
    {row&&(price?<Price data={data} item={row} refresh={refresh} fill={fill}/>:<Recipe key={picked} data={data} item={row} fill={fill}/>)}
    {data.verify&&!row&&<p>Повторный запрос не подтвердил нужную позицию.</p>}
  </section>;
}
