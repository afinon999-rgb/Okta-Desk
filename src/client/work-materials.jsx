import React,{useRef,useState} from 'react';
import {BriefcaseBusiness,Plus,Trash2,WineOff} from 'lucide-react';
import {branchLabel} from '../collections.js';
import {canEnterInitialDishStock,canParticipate,isLeader} from '../roles.js';
import {titleDay} from '../shared.js';
import {api,Dialog,Empty,Field,FormError,Select} from './ui.jsx';
import {useCollectionListing} from './collections.jsx';

export default function WorkMaterials({kind,viewer}){
  const duties=kind==='duties',heading=duties?'Должностные':'Бой посуды',Icon=duties?BriefcaseBusiness:WineOff;
  const places=viewer.locations||[];
  const {current,error,more,moreBusy,reload}=useCollectionListing('work-materials?kind='+kind);
  const stock=current?.stock||[];
  const [form,setForm]=useState(null),[deleting,setDeleting]=useState(null),[fault,setFault]=useState(''),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  function close(){if(!lock.current){setForm(null);setDeleting(null);setFault('');}}
  function field(key,value){setForm(previous=>({...previous,[key]:value}));}
  function count(branch,item){
    setFault('');
    setForm({id:crypto.randomUUID(),set_stock:true,branch,title:item?.title||'',
      quantity:item?String(Math.max(0,item.quantity-item.broken)):'',version:item?.version||0,broken:item?.broken||0});
  }
  async function save(event){
    event.preventDefault();if(lock.current)return;
    lock.current=true;setBusy(true);setFault('');
    try{
      await api('work-materials',deleting?{kind,id:deleting.id,remove:true}:{...form,kind,...!duties&&{quantity:Number(form.quantity)}});
      setForm(null);setDeleting(null);reload();
    }catch(e){setFault(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <section className="ops-materials" aria-label={heading}>
    <header className="section-heading"><h2>{heading}</h2>{(duties?isLeader(viewer):canParticipate(viewer))&&
      <button className="button primary" onClick={()=>{setFault('');setForm({id:crypto.randomUUID(),title:'',duties:'',branch:'',quantity:''});}}><Plus size={17}/>{duties?'Добавить должностную':'Записать бой'}</button>}</header>
    {error&&<div role="alert"><FormError message={error}/><button className="text-button" onClick={reload}>Повторить</button></div>}
    {!current&&!error&&<p role="status">Загружаем записи…</p>}
    {!duties&&current&&<section aria-label="Остатки посуды" className="panel ops-records">
      <h3>Остатки посуды</h3>
      {places.map(place=>{
        const items=stock.filter(row=>row.branch===place.id);
        return <details key={place.id}><summary><strong>{branchLabel(place.id,places)}</strong></summary>
          {items.length===0&&<p className="muted">Начальные остатки не указаны</p>}
          {items.map(item=><div key={item.item_key} className="section-heading">
            <span>{item.title} · {item.quantity-item.broken} шт.</span>
            {viewer.is_owner&&<button type="button" className="text-button" onClick={()=>count(place.id,item)}>Изменить остаток</button>}
          </div>)}
          {canEnterInitialDishStock(viewer)&&<button type="button" className="text-button" onClick={()=>count(place.id)}>Указать начальный остаток</button>}
        </details>;
      })}
    </section>}
    {current&&<div className="panel ops-records">{current.entries.length===0&&<Empty icon={Icon} title={duties?'Должностных пока нет':'Бой посуды пока не отмечали'}/>}
      {current.entries.map(entry=><article key={entry.id}>
        {duties?<details><summary><strong>{entry.title}</strong></summary><p className="ops-duties">{entry.body}</p></details>:
          <><strong>{entry.title} · {entry.body} шт.</strong><small>{branchLabel(entry.branch,viewer.task_locations||places)}</small></>}
        <footer><small>{entry.author_name} · {titleDay(entry.day,{day:'numeric',month:'long',year:'numeric'})}</small>
          {viewer.is_owner&&<button className="text-button" aria-label={'Удалить '+entry.title} onClick={()=>{setFault('');setDeleting(entry);}}><Trash2 size={16}/></button>}</footer>
      </article>)}</div>}
    {current?.cursor&&<button className="button secondary" disabled={moreBusy} onClick={more}>Показать ещё</button>}
    {(form||deleting)&&<Dialog title={deleting?'Удалить запись?':duties?'Новая должностная':form.set_stock?'Остаток посуды':'Бой посуды'} onClose={close}>
      <form className="form" onSubmit={save}>{deleting?<p>{deleting.title}</p>:<>
        {!duties&&<Field label="Точка" requiredMark><Select value={form.branch} required disabled={Boolean(form.set_stock)} onChange={e=>field('branch',e.target.value)}><option value="">Выберите точку</option>{places.map(p=><option key={p.id} value={p.id}>{branchLabel(p.id,places)}</option>)}</Select></Field>}
        <Field label={duties?'Название должностной':'Название посуды'} requiredMark><input required maxLength={160} readOnly={Boolean(form.version)} list={!duties&&!form.set_stock?'dish-stock-options':undefined} value={form.title} onChange={e=>field('title',e.target.value)}/></Field>
        {!duties&&!form.set_stock&&<datalist id="dish-stock-options">{stock.filter(row=>row.branch===form.branch).map(row=><option key={row.item_key} value={row.title}/>)}</datalist>}
        {duties?<Field label="Обязанности" requiredMark><textarea required rows={7} maxLength={10000} value={form.duties} onChange={e=>field('duties',e.target.value)}/></Field>:
          <Field label="Количество, шт." requiredMark><input type="number" inputMode="numeric" min={form.set_stock?0:1} step="1" max="100000" required value={form.quantity} onChange={e=>field('quantity',e.target.value)}/></Field>}</>}
        <FormError message={fault}/><div className="form-actions"><button type="button" className="button secondary" disabled={busy} onClick={close}>Отмена</button><button className={'button '+(deleting?'danger':'primary')} disabled={busy}>{deleting?'Удалить':'Сохранить'}</button></div>
      </form></Dialog>}
  </section>;
}
