import {MaterialTextEditor} from './material-text.jsx';
import {areaAudience} from '../shared.js';
import {DateInput} from './date-input.jsx';
import {branchLabel,fileType,photoLimit} from '../collections.js';
import {canAssignTaskTo,canDo,canEditMaterials,defaultRoles,isLeader} from '../roles.js';
import {shifts,shiftForTime} from '../shared.js';
import React,{useRef,useState} from 'react';
import { Paperclip, X, Trash2 } from 'lucide-react';
import { areas,kinds,repeats,cafeDay } from '../shared.js';
import { Field,Select,SaveButton,FormError,useSubmit,api,IconButton,EmojiChoices } from './ui.jsx';
import {WorkplaceField,workplaceValues} from './workplace.jsx';
import { chatRegions } from '../collections.js';
import { topicEmoji, validTopicEmoji } from '../topics.js';
const uid=()=>crypto.randomUUID();
function useEditor(initial){
  const [values,set]=useState(initial);
  function field(key){return {value:values[key]??'',onChange:e=>set(v=>({...v,[key]:e.target.value}))};}
  return [values,field,set];
}
const options=(obj)=>Object.entries(obj).map(([v,k])=><option key={v} value={v}>{k}</option>);
const editAreas=(viewer,key)=>Object.fromEntries(Object.entries(areas).filter(([code])=>canDo(viewer,key,code)));
export function TopicForm({ onSaved, kind='topic', initialArea = 'all',initialRegion='kmv' }) {
  const leadership=kind==='lead';
  const [values, field, setValues] = useEditor({
    title: '', description: '', ...(leadership?{kind:'lead'}:{region:initialRegion}),
    area: initialArea, emoji: topicEmoji({area: initialArea})
  });
  const [id] = useState(uid);
  const {busy, error, submit} = useSubmit(async () => {
    const emoji = values.emoji.trim();
    if (!validTopicEmoji(emoji)) throw new Error('Выберите один эмодзи из списка или введите его с клавиатуры.');
    return api('topic', {...values, id, emoji});
  }, onSaved);
  return <form onSubmit={submit} className="form topic-form">
    {leadership&&<p className="muted">Тему и сообщения увидит только руководство.</p>}
    <div className="topic-identity">
      <Field label="Эмодзи"><input className="topic-symbol-input" {...field('emoji')} spellCheck={false}
        required maxLength={64} onFocus={e=>e.target.select()} aria-label="Эмодзи темы"/></Field>
      <Field label="Название темы"><input {...field('title')} required maxLength={80} placeholder="Например, сезонное меню"/></Field>
    </div>
    <EmojiChoices label="Быстрый выбор эмодзи темы" selected={values.emoji}
      onPick={emoji=>setValues(current=>({...current, emoji}))}/>
    {!leadership&&<Field label="Регион чата"><Select {...field('region')}>{options(chatRegions)}</Select></Field>}
    <Field label="Раздел"><Select {...field('area')}>{options(areas)}</Select></Field>
    <Field label="О чём эта тема"><textarea {...field('description')} rows={2} maxLength={300} placeholder="Что здесь обсудить с коллегами"/></Field>
    <FormError message={error}/>
    <div className="form-actions"><SaveButton busy={busy}>Создать тему</SaveButton></div>
  </form>;
}
async function readAttachment(file){
  if(!file)return null;
  const type=fileType(file.name,''),declared=file.type==='image/jpg'?'image/jpeg':file.type;
  if(!(type.startsWith('image/')||type==='application/pdf')||(declared&&declared!=='application/octet-stream'&&declared!==type))
    throw new Error('Выберите фотографию или PDF с подходящим расширением.');
  if(file.size>photoLimit)throw new Error('Выберите фотографию или PDF размером до 20 МБ.');
  let name=file.name,blob=declared===type?file:file.slice(0,file.size,type);
  if(type.startsWith('image/')&&(file.size>1250000||!['image/jpeg','image/png','image/webp'].includes(type))){
    const objectUrl=URL.createObjectURL(blob);let img=new Image();
    try{img.src=objectUrl;await img.decode();const size=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
      const c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.naturalWidth*size));c.height=Math.max(1,Math.round(img.naturalHeight*size));
      const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);
      blob=await new Promise(resolve=>c.toBlob(resolve,'image/jpeg',.77));
      name=file.name.replace(/\.[^.]+$/,'')+'.jpg';
    }catch{throw new Error('Сохраните фото в формате JPEG или PNG и выберите его снова.');}finally{URL.revokeObjectURL(objectUrl);}
  }
  if(!blob||blob.size>1350000)throw new Error('Выберите файл до 1,3 МБ. Фотографии приложение уменьшает автоматически.');
  const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error('Не удалось прочитать файл.'));r.readAsDataURL(blob);});
  return {name,type:blob.type==='image/jpg'?'image/jpeg':blob.type,data};
}
export function MaterialForm({viewer,card,onSaved,initialKind='',initialArea=''}){
  const allowed=Object.fromEntries(Object.entries(areas).filter(([code])=>canEditMaterials(viewer,code)));
  const availableKinds=Object.fromEntries(Object.entries(kinds).filter(([key])=>key!=='recipe'&&(viewer.is_owner||viewer.role!=='sousChef'||['guide','checklist'].includes(key))));
  const kind=Object.hasOwn(availableKinds,initialKind)?initialKind:'guide';
  const area=Object.hasOwn(allowed,initialArea)?initialArea:Object.keys(allowed)[0];
  const [v,f,setValues]=useEditor(card||{title:'',summary:'',area,kind,steps:''}),[id]=useState(()=>card?.id||uid());
  const [file,setFile]=useState(null),[remove,setRemove]=useState(false);
  const {busy,error,submit}=useSubmit(async()=>api('material',{...v,id,edit:!!card,file:await readAttachment(file),removeFile:remove}),onSaved);
  return <form onSubmit={submit} className="form"><Field label="Название"><input {...f('title')} required maxLength={100} placeholder={v.kind==='guide'?'Например, настройка помола':v.kind==='checklist'?'Например, закрытие кухни':'Название материала'}/></Field>
    <div className={initialKind?'':'form-grid'}>{!initialKind&&<Field label="Тип материала"><Select {...f('kind')}>{options(availableKinds)}</Select></Field>}<Field label="Раздел"><Select {...f('area')}>{options(allowed)}</Select></Field></div>
    <Field label="Краткое описание"><input {...f('summary')} maxLength={360} placeholder="Что сотрудник найдёт в карточке"/></Field>
    {!card&&v.kind==='guide'&&v.area==='kitchen'&&canEditMaterials(viewer,'kitchen','guide')&&<><p className="muted">Черновик ТК сохраняется как кухонная инструкция. Утверждённые техкарты публикуются через каталог.</p><button type="button" className="text-button" disabled={!!v.steps?.trim()} onClick={()=>setValues(prev=>({...prev,title:prev.title||'Черновик ТК кухни',steps:'Черновик ТК кухни — не утверждённая техкарта\n\nСостав и количество:\n\nТехнология приготовления:\n\nВыход готового блюда:\n\nПодача и хранение:'}))}>Шаблон черновика ТК кухни</button></>}
    <MaterialTextEditor label={v.kind==='checklist'?'Пункты чек-листа':'Содержание'} value={v.steps} onChange={steps=>setValues(prev=>({...prev,steps}))} maxLength={14000}/>
    {isLeader(viewer)&&(!card?.file_name||viewer.is_owner)&&<Field label="Фото или PDF"><input type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.avif,.heic,.heif,.pdf" onChange={e=>{setFile(e.target.files[0]||null);setRemove(false);}}/></Field>}
    {viewer.is_owner&&card?.file_name&&!remove&&!file&&<div className="file-line"><Paperclip size={15}/>{card.file_name}<IconButton label="Убрать вложение" icon={X} onClick={()=>setRemove(true)}/></div>}
    <FormError message={error}/><div className="form-actions"><SaveButton busy={busy}>{card?'Сохранить изменения':'Добавить материал'}</SaveButton></div></form>;
}
export function TaskForm({data,task,day,onSaved,initialTime,branch}){
  const viewer=data.viewer,allowed=editAreas(viewer,'tasks.manage');
  const [v,f,set]=useEditor(task?{...task,branch:task.branch||branch||''}:{branch:branch||'',title:'',details:'',area:Object.keys(allowed)[0],start_date:day||cafeDay(),time:initialTime||'09:00',audience:'everyone',repeat_mode:'once',material_id:''});
  const [id]=useState(()=>task?.id||uid()),[who,setWho]=useState(task?.person_id?'person:'+task.person_id:task?.audience||'everyone');
  const staff=data.members.filter(p=>(p.home_format==='brew'||p.dual_access||p.is_owner)&&canAssignTaskTo(viewer,p.role_area||'all',p.is_lead));
  const roleList=Object.values(data.role_catalog||defaultRoles).filter(r=>canDo(viewer,'tasks.manage',r.area)).map(r=>[r.id,r.title]);
  const {busy,error,submit}=useSubmit(()=>api('task',{...v,id,edit:!!task,audience:who.startsWith('person:')?'everyone':who,person_id:who.startsWith('person:')?who.slice(7):null}),onSaved);
  const currentShift=shiftForTime(v.time);
  return <form onSubmit={submit} className="form task-editor">
    <Field label="Что нужно сделать"><input {...f('title')} required maxLength={110} placeholder="Например, пополнить станцию бара"/></Field>
    <Field label="Точка"><Select {...f('branch')} required disabled={!!(task?.branch&&task.has_completions)}><option value="" disabled>Выберите точку</option>{(viewer.task_locations||viewer.locations).map(p=><option key={p.id} value={p.id}>{branchLabel(p.id)}{p.address&&' · '+p.address}</option>)}</Select></Field>
    <div role="group" aria-label="Смена для задачи" className="task-shift-choice">{shifts.map(shift=><button key={shift.id} type="button"
      aria-pressed={currentShift?.id===shift.id} onClick={()=>set(prev=>({...prev,time:shift===currentShift?prev.time:shift.start}))}>
      <strong>{shift.label}</strong><small>{shift.start}–{shift.end}</small></button>)}</div>
    <div className="form-grid"><DateInput label="Дата" value={v.start_date} onChange={start_date=>set(current=>({...current,start_date}))} required min="2000-01-01" max="2099-12-31"/><Field label="Время, МСК"><input type="time" {...f('time')} required/></Field></div>
    {!currentShift&&<small className="muted">Задача появится в группе «Вне смен».</small>}
    <div className="form-grid"><Field label="Раздел"><Select {...f('area')}>{options(allowed)}</Select></Field><Field label="Кому назначить"><Select value={who} onChange={e=>setWho(e.target.value)}><option value="everyone">{areaAudience[v.area]}</option><optgroup label="По роли">{roleList.map(([r,n])=><option value={r} key={r}>{n}</option>)}</optgroup>{staff.length>0&&<optgroup label="Сотрудники">{staff.map(x=><option value={'person:'+x.id} key={x.id}>{x.name}</option>)}</optgroup>}</Select></Field></div>
    <details className="task-options" open={task?.details||task?.material_id||task&&task.repeat_mode!=='once'?true:undefined}><summary>Повторение, материал и подробности</summary><div className="form">
      <Field label="Повторение"><Select {...f('repeat_mode')}>{options(repeats)}</Select></Field>
      <Field label="Инструкция или техкарта"><Select {...f('material_id')}><option value="">Без материала</option>{data.materials.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</Select></Field>
      <Field label="Подробности"><textarea {...f('details')} rows={3} maxLength={3000} placeholder="Что важно учесть"/></Field>
    </div></details>
    <FormError message={error}/><div className="form-actions"><SaveButton busy={busy}>{task?'Сохранить изменения' :'Создать задачу'}</SaveButton></div></form>;
}
export function ProfileForm({viewer,onSaved}){
 const [name,setName]=useState(viewer.name),form=useRef(null);
 const {busy,error,submit}=useSubmit(()=>{
   const fields=new FormData(form.current),places=workplaceValues(fields);
   if(!places.workplace&&viewer.workplace)throw Error('Выберите основное место работы.');
   return api('profile',{name,...(places.workplace?places:{})});
 },onSaved);
 return <form ref={form} className="form" onSubmit={submit}><Field label="Имя в команде"><input value={name} onChange={e=>setName(e.target.value)} required maxLength={80}/></Field>
   <WorkplaceField format={viewer.home_format} initial={viewer.workplace} initialPlaces={viewer.workplaces} disabled={busy} required={Boolean(viewer.workplace)}/>
   <FormError message={error}/><div className="form-actions"><SaveButton busy={busy}>Сохранить профиль</SaveButton></div></form>;
}
