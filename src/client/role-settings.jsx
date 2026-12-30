import {StaffDirectory} from './staff-directory.jsx';
import {StaffPhoneEditor} from './staff-phone-editor.jsx';
import {ProfileForm} from './forms.jsx';
import {canManageStaff,roleProfile,roleOptionLabel,roleDisplayGroup,roleDisplayGroups} from '../roles.js';
import {RoleRates} from './payroll.jsx';
import {OwnerProfile} from './owner-profile.jsx';
import {RemoveAccount} from './account-controls.jsx';
import {StaffApplications} from './staff-applications.jsx';
import React,{useState} from 'react';
import {BriefcaseBusiness,ChevronRight,Plus,ShieldCheck} from 'lucide-react';
import {areas} from '../shared.js';
import {kitchenDocumentPermissions,canManageProfiles,canManageTeam,defaultRoles,ownerTitle,roleFunctions,signupRoles,leadershipPermissions,moderationPermissions,defaultParticipation,materialAreas,materialSections,materialWriterRoles,sousChefPermissions} from '../roles.js';
import {api,Dialog,Field,Filters,FormError,SaveButton,Select,useSubmit} from './ui.jsx';
import {Team} from './views.jsx';
import {goto} from './navigation.js';

const groups=[
  ['Чаты и главная',['topics.create','topics.pin','topics.delete','messages.pin','news.publish','topics.move']],
  ['Работа смены',['tasks.manage','tasks.delete','schedule.manage','materials.manage','materials.delete','duties.manage','warehouses.manage','training.publish']],
  ['Файлы и публикации',['invoices.upload','files.download']]
];
const materialReadLabel=key=>{const [kind,area]=key.split('.');return (kind==='recipes'?'Техкарты':'Обучение')+' · '+areas[area];};
export function roleCount(count,one,few,many){const n=Math.abs(count)%100,last=n%10;return count+' '+(n>=11&&n<=14?many:last===1?one:last>=2&&last<=4?few:many);}
const managementGroup=['Модерация команды',moderationPermissions];
function RoleEditor({viewer,role,creating,showGroups,canSetRates,owner,close,saved,archive,assignedCount,visibleCount}){
  const [ratesPending,setRatesPending]=useState(false),[ratesBusy,setRatesBusy]=useState(false),[ratesState,setRatesState]=useState('clean');
  const [title,setTitle]=useState(role.title),[area,setArea]=useState(role.area),[lead,setLead]=useState(role.lead);
  const [displayGroup,setDisplayGroup]=useState(role.display_group||'');
  const [selected,setSelected]=useState(role.permissions);
  const [configuredReads,setConfiguredReads]=useState(role.material_reads);
  const effectiveReads=configuredReads??materialSections.flatMap(kind=>materialAreas({role:role.id,profile:{...role,area,lead}},kind).map(department=>kind+'.'+department));
  const [documentKinds,setDocumentKinds]=useState(role.document_kinds??null);
  const initialReads=role.material_reads??materialSections.flatMap(kind=>materialAreas({role:role.id,profile:role},kind).map(department=>kind+'.'+department));
  const added=selected.filter(key=>!role.permissions.includes(key)),removed=role.permissions.filter(key=>!selected.includes(key));
  const [participates,setParticipates]=useState(role.participates??defaultParticipation(role.id));
  const dirty=title!==role.title||area!==role.area||lead!==role.lead||displayGroup!==(role.display_group||'')||JSON.stringify([...selected].sort())!==JSON.stringify([...role.permissions].sort())||JSON.stringify(configuredReads)!==JSON.stringify(role.material_reads)||JSON.stringify(documentKinds)!==JSON.stringify(role.document_kinds??null)||participates!==(role.participates??defaultParticipation(role.id));
  const {busy,error,submit,confirmed}=useSubmit(()=>api('role/profile',{id:role.id,title,area,lead,permissions:selected,permission_matrix:2,...(role.communication_denied||participates!==(role.participates??defaultParticipation(role.id)))&&{participates},...showGroups&&displayGroup&&{display_group:displayGroup},material_reads:configuredReads,document_kinds:documentKinds,version:role.version}),saved,{confirmSave:true});
  const archiveBlocked=dirty||busy||ratesPending||(assignedCount??visibleCount)>0;
  return <Dialog busy={busy||ratesBusy} title={creating?'Новая роль':'Настройки роли'} onClose={()=>{if(!busy&&!ratesBusy)close();}}>
    <form className="form role-editor" onSubmit={event=>{if(ratesPending){event.preventDefault();return;}submit(event);}}><fieldset className="submit-fields" disabled={busy||confirmed||ratesBusy}>
      <p className="role-help">{role.id.startsWith('custom:')?'Пользовательская роль':'Штатная роль'} · {lead?'Руководство':'Сотрудник'}</p>
      {!creating&&owner&&<p className="role-help">{Number.isInteger(assignedCount)?'С этой ролью в обоих форматах: '+roleCount(assignedCount,'аккаунт','аккаунта','аккаунтов')+' по текущим данным.':'В списке этого формата с этой ролью: '+roleCount(visibleCount,'сотрудник','сотрудника','сотрудников')+'.'} Изменения применятся к ролевому доступу. Владельческий доступ сохраняется.</p>}
      <Field label="Название роли"><input required maxLength={64} value={title} readOnly={Object.hasOwn(signupRoles,role.id)} placeholder="Например, старший смены" onChange={e=>setTitle(e.target.value)}/></Field>
      {(owner||roleProfile(viewer).lead)&&(creating||role.id.startsWith('custom:'))&&<Field label="Тип роли"><Select value={lead?'lead':'staff'} onChange={e=>{
        const nextLead=e.target.value==='lead';setLead(nextLead);
        if(!nextLead)setSelected(previous=>previous.filter(key=>!leadershipPermissions.includes(key)));
      }}><option value="staff">Сотрудник</option><option value="lead">Руководство · доступ к чату руководства</option></Select></Field>}
      <Field label="Рабочее направление"><Select value={area} disabled={role.id==='sousChef'} onChange={e=>setArea(e.target.value)}>{Object.entries(areas).map(([id,name])=><option key={id} value={id}>{id==='all'?'Все направления':name}</option>)}</Select></Field>
      <p className="role-help">{Object.hasOwn(signupRoles,role.id)?'Роль можно выбрать при регистрации.':'Роль назначают в профиле сотрудника.'} {role.id==='sousChef'?'В разделе материалов су-шеф может управлять кухонными инструкциями и чек-листами по выбранным правам.':'Направление определяет доступ к задачам и материалам. Право на изменение можно выдать отдельно от удаления.'}</p>
      <p className="role-help">Владелец, управляющий, шеф кухни и шеф бара могут удалять обычные темы и исправлять списания. Они и су-шеф управляют сотрудниками и местными ролями своего формата. Убрать опубликованную накладную в архив может каждый сотрудник с доступом к ней.</p>
      {showGroups&&<Field label="Группа должности в списке"><Select value={displayGroup||roleDisplayGroup({lead})} onChange={e=>setDisplayGroup(e.target.value)}>
        {Object.entries(roleDisplayGroups).map(([id,name])=><option key={id} value={id}>{name}</option>)}</Select></Field>}
      <fieldset className="permission-group"><legend>Базовый доступ</legend>
        <label><input type="checkbox" checked={participates} onChange={e=>setParticipates(e.target.checked)}/><span>Писать в чатах, отмечать задачи и скачивать вложения чатов и накладных</span></label>
      </fieldset>
      {!defaultParticipation(role.id)&&<p className="role-help">В режиме просмотра по умолчанию доступны личные текстовые сообщения. Если отключить ранее включённый базовый доступ, отправка личных сообщений тоже закроется.</p>}
      <fieldset className="permission-group"><legend>Просмотр материалов</legend>
        {materialSections.map(kind=>['bar','kitchen'].map(department=>{
          const key=kind+'.'+department;
          return <label key={key}><input type="checkbox" checked={effectiveReads.includes(key)} onChange={e=>setConfiguredReads(e.target.checked?[...effectiveReads,key]:effectiveReads.filter(value=>value!==key))}/><span>{kind==='recipes'?'Техкарты':'Обучение'} · {areas[department]}</span></label>;
        }))}
      </fieldset>
      {(lead?[...groups,managementGroup]:groups).map(([label,keys])=><fieldset className="permission-group" key={label}><legend>{label}</legend>
        {keys.filter(key=>key!=='accounts.remove'&&(owner||roleProfile(viewer).permissions.includes(key)||role.permissions.includes(key))&&(lead||!leadershipPermissions.includes(key)||role.id==='sousChef'&&['materials.manage','materials.delete'].includes(key))&&(!['materials.manage','materials.delete'].includes(key)||materialWriterRoles.includes(role.id))&&(role.id!=='sousChef'||sousChefPermissions.includes(key))).map(key=><label key={key}><input type="checkbox" checked={selected.includes(key)} onChange={e=>setSelected(previous=>e.target.checked?[...previous,key]:previous.filter(k=>k!==key))}/><span>{role.id==='sousChef'&&key==='materials.manage'?'Кухонные инструкции и чек-листы: создавать и изменять':role.id==='sousChef'&&key==='materials.delete'?'Кухонные инструкции и чек-листы: удалять':roleFunctions[key]}</span></label>)}
      </fieldset>)}
      {owner&&showGroups&&role.id.startsWith('custom:')&&(lead&&area==='kitchen'||selected.some(key=>kitchenDocumentPermissions.includes(key)))&&<fieldset className="permission-group"><legend>Кухонные документы · только владелец</legend>
        <p className="role-help">Только инструкции и чек-листы кухни. Нужен просмотр «Обучение · Кухня».</p>
        {kitchenDocumentPermissions.map(key=><label key={key}><input type="checkbox" checked={selected.includes(key)} disabled={!selected.includes(key)&&(!lead||area!=='kitchen')} onChange={e=>setSelected(old=>e.target.checked?[...old,key]:old.filter(value=>value!==key))}/><span>{roleFunctions[key]}</span></label>)}
      </fieldset>}
      {owner&&showGroups&&role.id.startsWith('custom:')&&lead&&area==='kitchen'&&<fieldset className="permission-group"><legend>Виды кухонных документов</legend>
        <p className="role-help">Эта настройка только ограничивает выбранные выше права создания, изменения и удаления. Она не включает их. Без отдельного ограничения остаются прежние инструкции и чек-листы.</p>
        <label><input type="checkbox" checked={documentKinds!==null} onChange={e=>setDocumentKinds(e.target.checked?['guide','checklist']:null)}/><span>Ограничить права по видам документов</span></label>
        {documentKinds!==null&&[['guide','Инструкции'],['checklist','Чек-листы']].map(([kind,label])=><label key={kind}><input type="checkbox" checked={documentKinds.includes(kind)} onChange={e=>setDocumentKinds(previous=>e.target.checked?[...previous,kind]:previous.filter(value=>value!==kind))}/><span>{label}</span></label>)}
      </fieldset>}
      <div className="role-help" role="status"><strong>Изменения при сохранении</strong>
        <p>Добавить функции: {added.map(key=>roleFunctions[key]).join('; ')||'нет'}. Снять функции: {removed.map(key=>roleFunctions[key]).join('; ')||'нет'}.</p>
        {(lead!==role.lead||area!==role.area)&&<p>Тип: {role.lead?'Руководство':'Сотрудник'} → {lead?'Руководство':'Сотрудник'}. Направление: {areas[role.area]} → {areas[area]}.</p>}
        {participates!==(role.participates??defaultParticipation(role.id))&&<p>Базовый доступ: {participates?'включить':'выключить'}.</p>}
        {JSON.stringify(initialReads)!==JSON.stringify(effectiveReads)&&<p>Просмотр материалов: {initialReads.map(materialReadLabel).join(', ')||'нет'} → {effectiveReads.map(materialReadLabel).join(', ')||'нет'}.</p>}
        {JSON.stringify(documentKinds)!==JSON.stringify(role.document_kinds??null)&&<p>Виды кухонных документов: {role.document_kinds?.map(kind=>kind==='guide'?'инструкции':'чек-листы').join(', ')??'без ограничения'} → {documentKinds?.map(kind=>kind==='guide'?'инструкции':'чек-листы').join(', ')??'без ограничения'}{documentKinds?.length===0?'нет разрешённых видов':''}.</p>}
      </div>
      {!creating&&(owner||role.workspace)&&(role.id.startsWith('custom:')||role.id==='sousChef')&&<button type="button" className="text-button" disabled={archiveBlocked} onClick={()=>archive(role)}>Убрать роль в архив</button>}
      {!creating&&(owner||role.workspace)&&(role.id.startsWith('custom:')||role.id==='sousChef')&&<p className="role-help" role="status">{ratesPending?'':dirty?'Сохраните изменения или закройте редактор без сохранения перед архивированием. ':(assignedCount??visibleCount)>0?'Архив недоступен: роль назначена сотрудникам. ':''}Роль можно убрать в архив, если она не назначена сотрудникам и не используется в заявках, задачах и действующей или будущей матрице зарплаты. Одинаковые названия штатной и пользовательской роли независимы.</p>}
      {!creating&&canSetRates&&<RoleRates role={role} onPendingChange={setRatesPending} onBusyChange={setRatesBusy} onStateChange={setRatesState}/>}</fieldset><FormError message={error}/>{ratesState==='dirty'&&<p role="status">Сохраните ставку или верните исходные значения перед сохранением функций роли{!creating&&(owner||role.workspace)&&(role.id.startsWith('custom:')||role.id==='sousChef')?' и архивированием':''}.</p>}<div className="form-actions"><SaveButton busy={busy} busyLabel={confirmed?'Обновляем…':undefined} disabled={ratesPending}>{confirmed?'Обновить список':creating?'Создать роль':'Сохранить функции'}</SaveButton></div>
    </form></Dialog>;
}

function ArchiveRole({role,close,saved}){
 const [title,setTitle]=useState(''),[type,setType]=useState('');
 const roleType=role.id==='sousChef'?'Штатная роль':'Пользовательская роль';
 const {busy,error,submit,confirmed}=useSubmit(()=>api('role/archive',{id:role.id,version:role.version,archived:!role.archived,confirm_title:title,confirm_type:type}),saved,{confirmSave:true});
 return <Dialog busy={busy} className="role-archive-dialog" title={role.archived?'Восстановить роль':'Архивировать роль'} onClose={()=>{if(!busy)close();}}><form className="form" onSubmit={submit}><fieldset className="submit-fields" disabled={busy||confirmed}>
  <p>{role.title} · {roleType}. {role.archived?'Вернутся прежние настройки. Новые права не включаются.':'Роль исчезнет из выбора, её настройки, ставки и история сохранятся. Назначения, заявки, задачи и действующая или будущая матрица зарплаты должны быть освобождены заранее.'}</p>
  <Field label={'Введите название «'+role.title+'»'}><input required value={title} onChange={e=>setTitle(e.target.value)}/></Field>
  <Field label="Подтвердите тип роли"><Select required value={type} onChange={e=>setType(e.target.value)}><option value="" disabled>Выберите тип</option><option>Пользовательская роль</option><option>Штатная роль</option></Select></Field>
  </fieldset><FormError message={error}/><div className="form-actions"><button type="button" className="button secondary" disabled={busy} onClick={close}>Отмена</button><SaveButton busy={busy} busyLabel={confirmed?'Обновляем…':undefined} disabled={title!==role.title||type!==roleType}>{confirmed?'Обновить список':role.archived?'Восстановить':'В архив'}</SaveButton></div>
 </form></Dialog>;
}

export function TeamSettings({data,editRole,removeAccount,profile,refresh,notify,applicationsOpen}){
  const [section,setSection]=useState('staff'),[editing,setEditing]=useState(null),[archiving,setArchiving]=useState(null);
  const catalog=data.role_catalog||defaultRoles,canEdit=canManageStaff(data.viewer),canSeeApplications=data.viewer.is_owner;
  const showGroups=data.viewer.active_format==='brew';
  const tab=canSeeApplications&&applicationsOpen?'applications':section;
  function selectTab(next){
    if(next==='applications'){goto('team','applications');return;}
    setSection(next);
    if(applicationsOpen)goto('team');
  }
  function create(){setEditing({id:'custom:'+crypto.randomUUID(),title:'',area:'all',lead:false,permissions:defaultRoles.member.permissions.filter(key=>data.viewer.is_owner||roleProfile(data.viewer).permissions.includes(key)),version:0,creating:true});}
  return <>{canEdit&&<Filters label="Управление командой" value={tab} setValue={selectTab} items={[['staff','Сотрудники'],['roles','Права ролей'],...canSeeApplications?[['applications','Заявки']]:[]]}/>}
    {tab==='staff'||!canEdit?<Team data={data} editRole={editRole} removeAccount={removeAccount} profile={profile} refresh={refresh}/>:tab==='applications'?<StaffApplications viewer={data.viewer} refresh={refresh} pendingCount={data.pending_applications} contactAt={data.application_contact_at}/>:<section className="panel role-list">
      <header><h2>Права ролей</h2><button className="button primary" onClick={create}><Plus size={17}/>Создать роль</button></header>
      {!data.viewer.is_owner&&<p className="role-help">Вы можете создавать, изменять и архивировать пользовательские роли своего формата. Общие роли настраивает владелец.</p>}
      {showGroups&&<h3>Владелец</h3>}<div className="role-row"><span className="icon-tile all"><ShieldCheck size={19} aria-hidden="true"/></span><span className="row-copy"><strong>{ownerTitle}</strong><small>{canSeeApplications?'Ваш аккаунт · Полный доступ к управлению обоими форматами':'Владельческие аккаунты и заявки изменяет только владелец'}</small></span></div>
      {(showGroups?Object.entries(roleDisplayGroups):[['','']]).map(([id,name])=><section key={id} className="role-display-group">{name&&<h3>{name}</h3>}
      {Object.values(catalog).filter(role=>!showGroups||roleDisplayGroup(role)===id).map(role=>{const Icon=role.lead?ShieldCheck:BriefcaseBusiness;return <button className="role-row" key={role.id} disabled={!data.viewer.is_owner&&role.workspace!==data.viewer.active_format} onClick={()=>setEditing(role)}>
        <span className="icon-tile all"><Icon size={19}/></span><span className="row-copy"><strong>{role.title}</strong><small>{role.id.startsWith('custom:')?'Пользовательская роль':'Штатная роль'} · {role.lead?'Руководство':Object.hasOwn(signupRoles,role.id)?'Выбор при регистрации':'Назначение в профиле'} · {role.area==='all'?'Все направления':areas[role.area]} · Включено функций — {role.permissions.length}</small></span><ChevronRight size={17}/>
      </button>;})}</section>)}
      {canEdit&&data.archived_roles?.length>0&&<section><h3>Архив ролей</h3>{data.archived_roles.map(role=><button className="role-row" key={role.id} onClick={()=>setArchiving(role)}><span className="row-copy"><strong>{roleOptionLabel(role)}</strong><small>Недоступна для назначения · Восстановить</small></span><ChevronRight size={17}/></button>)}</section>}</section>}
    {archiving&&canEdit&&<ArchiveRole key={data.viewer.id+'/'+data.viewer.active_format+'/'+archiving.id} role={archiving} close={()=>setArchiving(null)} saved={async()=>{if(await refresh()===null)throw Error('Не удалось обновить список.');setArchiving(null);setEditing(null);notify(archiving.archived?'Роль восстановлена':'Роль перемещена в архив');}}/>}
    {canEdit&&editing&&!archiving&&<RoleEditor viewer={data.viewer} key={data.viewer.id+'/'+data.viewer.active_format+'/'+editing.id} role={editing} showGroups={showGroups} canSetRates={data.viewer.is_owner&&showGroups} owner={data.viewer.is_owner} assignedCount={data.role_counts?.[editing.id]??(data.role_counts?0:undefined)} visibleCount={(data.members||[]).filter(member=>member.role===editing.id&&(member.home_format===data.viewer.active_format||member.dual_access)).length} archive={setArchiving} creating={!!editing.creating} close={()=>setEditing(null)}
      saved={async()=>{if(await refresh()===null)throw Error('Не удалось обновить список.');setEditing(null);notify(editing.creating?'Роль создана':'Функции роли сохранены');}}/>}
  </>;
}

export function FestTeamSettings(props){
  const {viewer,applicationsOpen,embedded=false}=props,[management,setManagement]=useState(false);
  const managementAllowed=canManageTeam(viewer)||canManageProfiles(viewer);
  return <section className={embedded?'team-section':'fest-team-page'}>{!embedded&&<header><button type="button" className="text-button" onClick={()=>goto('overview')}>На главную</button><h1>Сотрудники</h1></header>}
    {managementAllowed&&<Filters label="Раздел команды" value={management||applicationsOpen?'management':'directory'} setValue={value=>{setManagement(value==='management');if(applicationsOpen&&value!=='management')goto('team');}} items={[['directory','Справочник'],['management','Управление']]}/>}
    {managementAllowed&&(management||applicationsOpen)?<TeamManagement {...props} embedded/>:<StaffDirectory viewer={viewer}/>}
  </section>;
}
function TeamManagement({viewer,applicationsOpen,refresh,notify,embedded=false}){
  const [selfProfile,setSelfProfile]=useState(false),[profileBusy,setProfileBusy]=useState(false);
  const [records,setRecords]=useState(null),[error,setError]=useState(''),[editing,setEditing]=useState(null),[removing,setRemoving]=useState(null);
  const load=React.useCallback(()=>api('account/owner-directory'),[]);
  React.useEffect(()=>{
    let active=true;
    load().then(result=>{if(active)setRecords(result);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[load,viewer.id]);
  async function reload(){
    const [result,next]=await Promise.all([load(),refresh()]);
    if(next===null)throw Error('Не удалось обновить список.');
    setError('');setRecords(result);return result;
  }
  return <section className={embedded?'team-section':'fest-team-page'}>{!embedded&&<header><button className="text-button" onClick={()=>goto('overview')}>На главную</button><h1>Сотрудники и роли</h1></header>}
    {error&&<div><FormError message={error}/><button className="text-button" onClick={()=>reload().catch(e=>setError(e.message))}>Повторить</button></div>}
    {records?<TeamSettings data={{viewer,...records}} applicationsOpen={applicationsOpen} refresh={reload} notify={notify} editRole={setEditing} removeAccount={setRemoving} profile={()=>setSelfProfile(true)}/>:!error&&<p role="status">Открываем список сотрудников…</p>}
    {selfProfile&&<Dialog busy={profileBusy} title="Редактировать профиль" onClose={()=>{if(!profileBusy)setSelfProfile(false);}}><StaffPhoneEditor/><ProfileForm onBusyChange={setProfileBusy} viewer={viewer} onSaved={async()=>{await reload();setSelfProfile(false);}}/></Dialog>}
    {editing&&<Dialog title="Профиль сотрудника" onClose={()=>setEditing(null)}><OwnerProfile viewer={viewer} id={editing.id} onSaved={async()=>{await reload();setEditing(null);notify('Профиль сохранён');}}/></Dialog>}
    {removing&&<Dialog title="Убрать сотрудника в архив?" onClose={()=>setRemoving(null)}><RemoveAccount viewer={viewer} person={removing} onCancel={()=>setRemoving(null)} onRemoved={async()=>{await reload();setRemoving(null);notify('Сотрудник в архиве');}}/></Dialog>}
  </section>;
}
