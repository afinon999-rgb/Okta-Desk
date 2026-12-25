import {prepareCompatiblePhoto} from './compatible-photo.js';
import {requestDeadline} from './request-deadline.js';
import {useRequestSignal} from './request-signal.js';
import {boundedJson} from './api.js';
import {upload} from './collections.jsx';
import {cancelFileUploads,forgetFileUploads,progressText} from './chunk-upload.js';
import {prepareCameraPhoto} from './camera-photo.js';
import {prepareUploadFile} from './upload-file.js';
import {MaterialTextEditor} from './material-text.jsx';
import {areaAudience} from '../shared.js';
import {DateInput} from './date-input.jsx';
import {allowedFile,bytesLabel,collectionFileLimit,maxFiles,branchLabel,fileType,photoLimit} from '../collections.js';
import {roleOptionLabel,canAssignTaskTo,canDo,canEditMaterials,defaultRoles,isLeader} from '../roles.js';
import {shifts,shiftForTime} from '../shared.js';
import React,{useEffect,useRef,useState} from 'react';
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
export function TopicForm({ onSaved, kind='topic', initialArea = 'all',initialRegion='kmv',onBusyChange }) {
  const leadership=kind==='lead';
  const [values, field, setValues] = useEditor({
    title: '', description: '', ...(leadership?{kind:'lead'}:{region:initialRegion}),
    area: initialArea, emoji: topicEmoji({area: initialArea})
  });
  const [id] = useState(uid);
  const {busy, error, submit,confirmed} = useSubmit(async () => {
    const emoji = values.emoji.trim();
    if (!validTopicEmoji(emoji)) throw new Error('Выберите один эмодзи из списка или введите его с клавиатуры.');
    return api('topic', {...values, id, emoji});
  }, onSaved,{confirmSave:true,onBusyChange});
  const feedback=useRef(null);
  useEffect(()=>{if(error)feedback.current?.scrollIntoView({block:'nearest'});},[error]);
  return <form onSubmit={submit} className="form topic-form"><fieldset className="submit-fields" disabled={busy||confirmed}>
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
    </fieldset><div ref={feedback}><FormError message={error}/>
    <div className="form-actions"><SaveButton busy={busy} busyLabel={confirmed?'Обновляем…':undefined}>{confirmed?'Обновить список':'Создать тему'}</SaveButton></div></div>
  </form>;
}
async function readAttachment(file,signal){
  if(!file)return null;
  ({file}=await prepareUploadFile(file));if(file.type==='image/jpeg')file=await prepareCompatiblePhoto(file,photoLimit);
  const type=fileType(file.name,''),declared=file.type==='image/jpg'?'image/jpeg':file.type;
  if(!(type.startsWith('image/')||type==='application/pdf')||(declared&&declared!=='application/octet-stream'&&declared!==type))
    throw new Error('Выберите фотографию или PDF с подходящим расширением.');
  if(file.size>photoLimit)throw new Error('Выберите фотографию или PDF размером до 20 МБ.');
  let name=file.name,blob=declared===type?file:file.slice(0,file.size,type);
  if(type.startsWith('image/')&&(file.size>1250000||!['image/jpeg','image/png','image/webp'].includes(type))){
    const prepared=await prepareCameraPhoto(file,1250000,{normalize:true,jpegOnly:true});
    blob=prepared.file;name=prepared.file.name;
  }
  if(!blob||blob.size>1350000)throw new Error('Выберите файл до 1,3 МБ. Фотографии приложение уменьшает автоматически.');
  if(signal?.aborted)throw Object.assign(Error('Подготовка отменена.'),{cancelled:true});
  const data=await new Promise((resolve,reject)=>{
    const r=new FileReader(),finish=(fn,value)=>{signal?.removeEventListener('abort',cancel);fn(value);};
    const cancelled=()=>Object.assign(Error('Подготовка отменена.'),{cancelled:true});
    const cancel=()=>{signal?.removeEventListener('abort',cancel);r.abort();reject(cancelled());};
    r.onload=()=>finish(resolve,String(r.result).split(',')[1]);r.onerror=()=>finish(reject,Error('Не удалось прочитать файл.'));r.onabort=()=>finish(reject,cancelled());
    if(signal?.aborted){cancel();return;}signal?.addEventListener('abort',cancel,{once:true});r.readAsDataURL(blob);
  });
  return {name,type:blob.type==='image/jpg'?'image/jpeg':blob.type,data};
}
export function MaterialForm({viewer,card,onSaved,initialKind='',initialArea='',onBusyChange}){
  const signal=useRequestSignal(viewer.id+'/'+viewer.active_format);
  const allowed=Object.fromEntries(Object.entries(areas).filter(([code])=>canEditMaterials(viewer,code)));
  const availableKinds=Object.fromEntries(Object.entries(kinds).filter(([key])=>key!=='recipe'&&Object.keys(allowed).some(area=>canEditMaterials(viewer,area,key))));
  const kind=initialKind||(Object.hasOwn(availableKinds,'guide')?'guide':Object.keys(availableKinds)[0]||'');
  const area=Object.hasOwn(allowed,initialArea)?initialArea:Object.keys(allowed)[0];
  const [v,f,setValues]=useEditor(card||{title:'',summary:'',area,kind,steps:''}),[id]=useState(()=>card?.id||uid());
  const [file,setFile]=useState(null),[remove,setRemove]=useState(false),[batch,setBatch]=useState([]),[selectError,setSelectError]=useState(''),[progress,setProgress]=useState('');
  const pending=useRef(null),selecting=useRef(false),completed=useRef(null);
  useEffect(()=>()=>{for(const item of pending.current?.files||[])cancelFileUploads(item.file);},[]);
  function clearMedia(){for(const item of pending.current?.files||[])cancelFileUploads(item.file);if(pending.current)boundedJson('entry/cancel-upload',{id:pending.current.id},20000).catch(()=>{});pending.current=null;setBatch([]);setSelectError('');}
  useEffect(()=>{if(v.kind!=='guide')clearMedia();else setFile(null);},[v.kind]);
  async function chooseMedia(event){
    const incoming=Array.from(event.target.files||[]);event.target.value='';if(!incoming.length||selecting.current)return;
    selecting.current=true;setSelectError('');
    try{
      if(incoming.length>maxFiles)throw Error('За раз можно добавить до восьми файлов.');
      const files=await Promise.all(incoming.map(async raw=>{
        let {file,mime}=await prepareUploadFile(raw);const limit=collectionFileLimit('guide-media',mime);if(mime==='image/jpeg'){file=await prepareCompatiblePhoto(file,limit);mime=file.type;}
        if(!allowedFile('guide-media',mime)||!file.size||file.size>limit)throw Error('Выберите другой файл «'+file.name+'». Максимум '+bytesLabel(limit)+'.');
        return {id:crypto.randomUUID(),file,mime};
      }));
      if(signal.aborted)return;
      for(const item of pending.current?.files||[])cancelFileUploads(item.file);
      pending.current={id:crypto.randomUUID(),files};setBatch(files);
    }catch(e){setSelectError(e.message);}finally{selecting.current=false;}
  }
  const permitted=canEditMaterials(viewer,v.area,v.kind)&&(!card||canEditMaterials(viewer,card.area,card.kind));
  const {busy,error,submit,confirmed}=useSubmit(async()=>{
    if(!permitted)throw Error('Для вашей роли этот вид материала недоступен.');
    if(selecting.current||selectError)throw Error(selectError||'Дождитесь подготовки файлов.');
    const attachment=file?await requestDeadline(own=>readAttachment(file,own),{timeoutMs:120000,signal,message:'Не удалось подготовить вложение. Файл сохранён в форме. Повторите сохранение.'}):null;
    if(signal.aborted)throw Object.assign(Error('Запрос отменён.'),{cancelled:true});
    const payload={...v,id,edit:!!card,file:attachment,removeFile:remove},payloadKey=JSON.stringify(payload);
    if(completed.current?.key===payloadKey)return completed.current.result;
    const draft=pending.current;let result;
    if(draft&&draft.key!==JSON.stringify(payload)){
      if(draft.key){boundedJson('entry/cancel-upload',{id:draft.id},20000).catch(()=>{});for(const item of draft.files)cancelFileUploads(item.file);draft.id=crypto.randomUUID();draft.files=draft.files.map(item=>({...item,id:crypto.randomUUID()}));}
      draft.key=JSON.stringify(payload);
    }
    if(draft){
      try{
        const target={id:draft.id,material:id,materialData:payload,files:draft.files.map(({id,file,mime})=>({id,name:file.name,size:file.size,mime}))},total=draft.files.reduce((n,item)=>n+item.file.size,0);let sent=0;
        const ready=await boundedJson('material/media',{...target,action:'begin-form'},60000,signal);
        if(!ready.ready){
          for(const [index,item] of draft.files.entries()){
            if(signal.aborted)throw Object.assign(Error('Запрос отменён.'),{cancelled:true});
            if(!ready.uploaded.includes(item.id))await upload(item.id,item.file,(n,phase)=>!signal.aborted&&setProgress(phase==='checking'?'Проверяем содержимое…':progressText(index+1,draft.files.length,sent+n,total)));
            sent+=item.file.size;
          }
          setProgress('Сохраняем материал…');
        }
        result=await boundedJson('material/media',{...target,action:'save-form'},60000,signal);
        for(const item of draft.files)forgetFileUploads(item.file);pending.current=null;setBatch([]);
      }catch(e){if(!signal.aborted)e.message+=' Повторите сохранение для продолжения загрузки.';throw e;}
      finally{if(!signal.aborted)setProgress('');}
    }
    result ||= await boundedJson('material',payload,payload.file?240000:20000,signal);completed.current={key:payloadKey,result};return result;
  },onSaved,{confirmSave:true,onBusyChange});
  if(!permitted)return <FormError message="Для вашей роли этот вид материала недоступен."/>;
  return <form onSubmit={submit} className="form"><fieldset disabled={busy||confirmed} className="material-form-fields"><Field label="Название"><input {...f('title')} required maxLength={100} placeholder={v.kind==='guide'?'Например, настройка помола':v.kind==='checklist'?'Например, закрытие кухни':'Название материала'}/></Field>
    <div className={initialKind?'':'form-grid'}>{!initialKind&&<Field label="Тип материала"><Select {...f('kind')}>{options(availableKinds)}</Select></Field>}<Field label="Раздел"><Select {...f('area')}>{options(allowed)}</Select></Field></div>
    <Field label="Краткое описание"><input {...f('summary')} maxLength={360} placeholder="Что сотрудник найдёт в карточке"/></Field>
    {!card&&v.kind==='guide'&&v.area==='kitchen'&&canEditMaterials(viewer,'kitchen','guide')&&<><p className="muted">Черновик ТК сохраняется как кухонная инструкция. Утверждённые техкарты публикуются через каталог.</p><button type="button" className="text-button" disabled={!!v.steps?.trim()} onClick={()=>setValues(prev=>({...prev,title:prev.title||'Черновик ТК кухни',steps:'Черновик ТК кухни — не утверждённая техкарта\n\nСостав и количество:\n\nТехнология приготовления:\n\nВыход готового блюда:\n\nПодача и хранение:'}))}>Шаблон черновика ТК кухни</button></>}
    <MaterialTextEditor label={v.kind==='checklist'?'Пункты чек-листа':'Содержание'} value={v.steps} onChange={steps=>setValues(prev=>({...prev,steps}))} maxLength={14000}/>
    {v.kind!=='guide'&&isLeader(viewer)&&(!card?.file_name||viewer.is_owner)&&<div className="field"><span>Фото или PDF</span><label className="button secondary file-pick"><Paperclip size={17} aria-hidden="true"/>Выбрать фото или PDF<input type="file" aria-label="Фото или PDF" accept=".jpg,.jpeg,.jfif,.png,.webp,.gif,.avif,.heic,.heif,.pdf" onChange={e=>{setFile(e.target.files[0]||null);setRemove(false);}}/></label>{file&&<small>{file.name} · {bytesLabel(file.size)}</small>}</div>}
    {viewer.is_owner&&card?.file_name&&!remove&&!file&&<div className="file-line"><Paperclip size={15}/>{card.file_name}<IconButton label="Убрать вложение" icon={X} onClick={()=>setRemove(true)}/></div>}
    {v.kind==='guide'&&<><div className="field"><span>Фото, видео или PDF</span><label className="button secondary file-pick"><Paperclip size={17} aria-hidden="true"/>Выбрать фото, видео или PDF<input type="file" aria-label="Фото, видео или PDF" multiple accept="image/*,video/*,application/pdf,.jfif,.heic,.heif,.m4v,.mov,.mp4,.webm,.pdf" onChange={chooseMedia}/></label></div><small>Фото и PDF до 20 МиБ. Видео MP4, MOV, WebM до 800 МиБ. Материал и вложения будут опубликованы после сохранения.</small>{(batch.length>0||selectError)&&<button type="button" className="text-button" onClick={clearMedia}>Убрать выбранные файлы</button>}{batch.length>0&&<ul className="selected-files">{batch.map(item=><li key={item.id}>{item.file.name} · {bytesLabel(item.file.size)}</li>)}</ul>}</>}
    </fieldset>{progress&&<p role="status">{progress}</p>}<FormError message={selectError||error}/><div className="form-actions"><SaveButton busy={busy} busyLabel={confirmed?'Обновляем…':undefined}>{confirmed?'Обновить список':card?'Сохранить изменения':'Добавить материал'}</SaveButton></div></form>;
}
export function TaskForm({data,task,day,onSaved,initialTime,branch,onBusyChange}){
  const viewer=data.viewer,allowed=editAreas(viewer,'tasks.manage');
  const [v,f,set]=useEditor(task?{...task,branch:task.branch||branch||''}:{branch:branch||'',title:'',details:'',area:Object.keys(allowed)[0],start_date:day||cafeDay(),time:initialTime||'09:00',audience:'everyone',repeat_mode:'once',material_id:''});
  const [id]=useState(()=>task?.id||uid()),[who,setWho]=useState(task?.person_id?'person:'+task.person_id:task?.audience||'everyone');
  const staff=data.members.filter(p=>(p.home_format==='brew'||p.dual_access||p.is_owner)&&canAssignTaskTo(viewer,p.role_area||'all',p.is_lead));
  const roleList=Object.values(data.role_catalog||defaultRoles).filter(r=>canDo(viewer,'tasks.manage',r.area)).map(r=>[r.id,roleOptionLabel(r)]);
  const {busy,error,submit,confirmed}=useSubmit(()=>api('task',{...v,id,edit:!!task,audience:who.startsWith('person:')?'everyone':who,person_id:who.startsWith('person:')?who.slice(7):null}),onSaved,{confirmSave:true,onBusyChange});
  const currentShift=shiftForTime(v.time);
  return <form onSubmit={submit} className="form task-editor"><fieldset className="submit-fields" disabled={busy||confirmed}>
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
    </fieldset><FormError message={error}/><div className="form-actions"><SaveButton busy={busy} busyLabel={confirmed?'Обновляем…':undefined}>{confirmed?'Обновить список':task?'Сохранить изменения' :'Создать задачу'}</SaveButton></div></form>;
}
export function ProfileForm({viewer,onSaved,onBusyChange}){
 const [name,setName]=useState(viewer.name),form=useRef(null);
 const {busy,error,submit,confirmed}=useSubmit(()=>{
   const fields=new FormData(form.current),places=workplaceValues(fields);
   if(!places.workplace&&viewer.workplace)throw Error('Выберите основное место работы.');
   return api('profile',{name,...(places.workplace?places:{})});
 },onSaved,{confirmSave:true,onBusyChange});
 return <form ref={form} className="form" onSubmit={submit}><fieldset className="submit-fields" disabled={busy||confirmed}><Field label="Имя в команде"><input value={name} onChange={e=>setName(e.target.value)} required maxLength={80}/></Field>
   <WorkplaceField format={viewer.home_format} initial={viewer.workplace} initialPlaces={viewer.workplaces} disabled={busy} required={Boolean(viewer.workplace)}/>
   </fieldset><FormError message={error}/><div className="form-actions"><SaveButton busy={busy} busyLabel={confirmed?'Обновляем…':undefined}>{confirmed?'Обновить список':'Сохранить профиль'}</SaveButton></div></form>;
}
