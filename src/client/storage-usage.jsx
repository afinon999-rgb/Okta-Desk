import React,{useEffect,useState} from 'react';
import {api,FormError} from './ui.jsx';

const categories={invoices:'Накладные',writeoffs:'Фото списаний',chat:'Файлы и голосовые чатов',training:'Обучение',support:'Скриншоты обращений',other:'Другие вложения'};
const number=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
function volume(bytes){
  if(bytes===0)return '0 Б';
  if(bytes<1000)return bytes+' Б';
  if(bytes<1e6)return number.format(bytes/1e3)+' КБ';
  if(bytes<1e9)return number.format(bytes/1e6)+' МБ';
  return number.format(bytes/1e9)+' ГБ';
}
export default function StorageUsage(){
  const [data,setData]=useState(null),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  useEffect(()=>{
    let active=true;setError('');
    api('storage/usage').then(value=>{if(active)setData(value);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[revision]);
  if(error)return <><FormError message={error}/><button className="button secondary" onClick={()=>setRevision(n=>n+1)}>Повторить</button></>;
  if(!data)return <p role="status">Считаем объём вложений…</p>;
  return <section className="storage-usage" aria-label="Учтённые вложения">
    <strong>{volume(data.used)} из запланированных {volume(data.budget)}</strong>
    <progress aria-label="Объём вложений приложения" value={Math.min(data.used,data.budget)} max={data.budget}/>
    {data.warning&&<p role="status">Занято не меньше 80% запланированного места. Проверьте остаток в REG Облаке перед следующей крупной загрузкой.</p>}
    <dl>{Object.entries(categories).filter(([id])=>id!=='other'||data.groups.other).map(([id,label])=><div key={id}><dt>{label}</dt><dd>{volume(data.groups[id])}</dd></div>)}</dl>
    <small>Здесь учтены вложения по данным приложения. Полный объём бакета и резервные копии показывает REG Облако.</small>
  </section>;
}
