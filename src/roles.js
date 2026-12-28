export const signupRoles = {
  barista:'Бариста',
  cook:'Повар',
  utility:'Кухонный рабочий',
  other:'Другое'
};
export const otherRoleHint='Стартовый доступ — просмотр. Владелец может назначить другую должность.';
export const ownerTitle='Владелец кофейни';
export const ownerRoleId='owner';
const appointedRoles = {
  courier:'Доставщик',waiter:'Официант',
  barTrainer:'Тренер бара',
  kitchenTrainer:'Тренер кухни',
  sousChef:'Су-шеф',
  prepCook:'Заготовщик',
  barTrainee:'Стажёр бара',kitchenTrainee:'Стажёр кухни',
  techSpecialist:'Технический специалист'
};
export const roleOptionLabel=role=>role.id==='owner'?role.title:role.title+' · '+(role.id.startsWith('custom:')?'Пользовательская':'Штатная')+(role.lead?' · Руководство':'');
export const documentKinds=['guide','checklist'];
export const documentKindsMarker='document-kinds.v1';
export const roleArchiveMarker='role.archived.v1';
export const kitchenDocumentPermissions=['kitchen-documents.manage','kitchen-documents.delete'];
export const roleFunctions = {
  'kitchen-documents.manage':'Кухонные инструкции и чек-листы: создавать и изменять',
  'kitchen-documents.delete':'Кухонные инструкции и чек-листы: удалять',
  'topics.create':'Создавать темы',
  'topics.pin':'Закреплять темы в списке общих чатов',
  'topics.delete':'Убирать новостные темы из списка команды',
  'messages.pin':'Закреплять сообщения в групповых чатах',
  'chat.mute':'Ограничивать отправку сообщений в рабочих чатах',
  'accounts.remove':'Убирать сотрудников в архив',
  'news.publish':'Публиковать объявления и новости',
  'topics.move':'Переносить темы между регионами',
  'tasks.manage':'Создавать и редактировать задачи',
  'tasks.delete':'Удалять задачи',
  'schedule.manage':'Составлять график смен',
  'materials.manage':'Редактировать техкарты и инструкции',
  'materials.delete':'Удалять инструкции и чек-листы',
  'duties.manage':'Создавать и редактировать должностные',
  'warehouses.manage':'Менять склады и начальные остатки',
  'files.download':'Скачивать оригиналы из материалов и обучения',
  'training.publish':'Публиковать обучение',
  'invoices.upload':'Загружать накладные',
  'entries.moderate':'Управлять прежними записями'
};
export const roleDisplayGroups={top:'Топ-руководство',lead:'Руководство',staff:'Сотрудники'};
export const roleDisplayGroup=role=>role?.display_group||(role?.lead?'lead':'staff');
export const leadRoles=['manager','barChef','kitchenChef'];
export const materialWriterRoles=[...leadRoles,'sousChef'];
const titles={manager:'Руководитель кофейни',barChef:'Шеф бара',kitchenChef:'Шеф кухни',...signupRoles,...appointedRoles,member:'Сотрудник'};
const departments={
  barTrainee:'bar',kitchenTrainee:'kitchen',barChef:'bar',barista:'bar',waiter:'bar',barTrainer:'bar',
  kitchenChef:'kitchen',cook:'kitchen',kitchenTrainer:'kitchen',sousChef:'kitchen',prepCook:'kitchen',
  utility:'service'
};
const staff=['invoices.upload'];
export const sousChefPermissions=[...staff,'materials.manage','materials.delete'];
export const participationKey='team.participate';
export const defaultParticipation=id=>!['other','techSpecialist'].includes(id);
export const canHandleReports=person=>Boolean(person?.is_owner||person?.role==='techSpecialist');
export const canParticipate=person=>Boolean(person&&(person.is_owner||(person.profile?.participates??defaultParticipation(person.role))));
export const canDirectText=person=>Boolean(person?.staff_access&&(canParticipate(person)||
  ['other','techSpecialist'].includes(person.role)&&!person.profile?.archived&&!person.profile?.communication_denied));
export const canManageTeam=person=>Boolean(person?.staff_access&&(person.is_owner||person.role==='manager'));
export const canManageStock=person=>Boolean(person?.is_owner||(canParticipate(person)&&canDo(person,'warehouses.manage')));
export const canEnterInitialDishStock=canManageStock;
export const extendedRolePermissions=['topics.delete','tasks.delete','materials.delete','duties.manage','warehouses.manage'];
const chief=[...staff,'topics.create','topics.delete','chat.mute','topics.pin','messages.pin',
  'news.publish','tasks.manage','tasks.delete','schedule.manage','materials.manage',
  'duties.manage','warehouses.manage','training.publish','files.download'];
export const moderationPermissions=['chat.mute','accounts.remove'];
export const leadershipPermissions=['topics.create','topics.delete','tasks.delete',
  'schedule.manage','materials.manage','materials.delete','duties.manage',
  'warehouses.manage','news.publish','files.download',...moderationPermissions];
export function defaultModerationPermission(key,id,lead){
  return lead&&(key==='chat.mute'||key==='accounts.remove'&&id==='manager');
}
export const defaultRoles=Object.fromEntries(Object.entries(titles).map(([id,title])=>[id,{
  id,title,area:departments[id]||'all',lead:leadRoles.includes(id),version:0,
  participates:defaultParticipation(id),
  permissions:!defaultParticipation(id)?[]:id==='manager'?Object.keys(roleFunctions).filter(key=>!kitchenDocumentPermissions.includes(key)):leadRoles.includes(id)?chief:id==='sousChef'?sousChefPermissions:staff
}]));
export function roleProfile(person){
  return person?.profile||defaultRoles[person?.role]||defaultRoles.member;
}
export const isLeader=person=>Boolean(person?.is_owner||!roleProfile(person).archived&&roleProfile(person).lead);
export function staffDepartment(person){
  const {area}=roleProfile(person);
  if(area==='kitchen'||(person?.role==='utility'&&area==='service'))return 'kitchen';
  if(area==='bar')return 'bar';
  return null;
}
export const canReadStaffSchedule=person=>Boolean(person?.staff_access&&person.active_format==='brew'&&!['assistant','removed'].includes(person.role));
// null allows both departments. A role with no department has no access to either.
export const scheduleRecipeArea=person=>isLeader(person)?null:(staffDepartment(person)||'none');
const materialDepartments=['bar','kitchen'];
export const materialSections=['recipes','training'];
export const materialReadKeys=materialSections.flatMap(kind=>materialDepartments.map(area=>kind+'.'+area));
export function materialAreas(person,kind){
  if(!person||!materialSections.includes(kind))return [];
  if(person.is_owner)return materialDepartments;
  const configured=roleProfile(person).material_reads;
  if(configured)return materialDepartments.filter(area=>configured.includes(kind+'.'+area));
  if(kind==='training')return materialDepartments;
  const department=scheduleRecipeArea(person);
  return materialDepartments.filter(area=>!department||department===area);
}
export function recipeDepartment(person){
  const areas=materialAreas(person,'recipes');
  return areas.length===2?null:areas[0]||'none';
}
export function canDo(person,key,area){
  if(!person)return false;
  if(person.is_owner)return true;
  const profile=roleProfile(person);
  if(profile.archived)return false;
  if(person.role==='sousChef'&&!sousChefPermissions.includes(key))return false;
  if(key==='materials.manage'||key==='materials.delete'){
    if(Object.hasOwn(defaultRoles,person.role)&&!materialWriterRoles.includes(person.role))return false;
    if(person.role==='sousChef'&&area&&area!=='kitchen')return false;
  }
  if(!profile.lead&&leadershipPermissions.includes(key)&&!(person.role==='sousChef'&&['materials.manage','materials.delete'].includes(key)))return false;
  return profile.permissions.includes(key)&&(!area||profile.area==='all'||profile.area===area||profile.area==='kitchen'&&area==='service');
}
// A custom leadership title must not turn the material permission into an extra writer role.
export function canManageKitchenDocuments(person,key,area,kind){
  const profile=roleProfile(person);
  return Boolean(person?.staff_access&&person.active_format==='brew'&&person.role?.startsWith('custom:')&&profile.lead&&profile.area==='kitchen'&&
    (!area||area==='kitchen')&&(!profile.document_kinds||(!kind?profile.document_kinds.length>0:profile.document_kinds.includes(kind)))&&(!kind||['guide','checklist'].includes(kind))&&materialAreas(person,'training').includes('kitchen')&&profile.permissions.includes(key));
}
export function canEditMaterials(person,area,kind){
  return canManageKitchenDocuments(person,'kitchen-documents.manage',area,kind)||Boolean(person&&(person.is_owner||materialWriterRoles.includes(person.role)&&canDo(person,'materials.manage',area)&&(person.role!=='sousChef'||!kind||['guide','checklist'].includes(kind))));
}
export function canEditTraining(person,area){
  return Boolean((person?.is_owner||materialWriterRoles.includes(person?.role))&&person?.staff_access&&person.active_format==='brew'&&person.role!=='assistant'&&materialAreas(person,'training').includes(area)&&canEditMaterials(person,area,'guide'));
}
export function canRemoveMaterial(person,area,kind){
  return canManageKitchenDocuments(person,'kitchen-documents.delete',area,kind)||Boolean(person&&(person.is_owner||
    materialWriterRoles.includes(person.role)&&canDo(person,'materials.delete',area)));
}
export const canEditDuties=person=>Boolean(person&&(person.is_owner||canDo(person,'duties.manage')));
export function canAssignTaskTo(viewer,area,recipientIsLeader){
  return canDo(viewer,'tasks.manage',area)||
    Boolean(recipientIsLeader&&isLeader(viewer)&&canDo(viewer,'tasks.manage'));
}
export const canDownloadWorkFiles=person=>canParticipate(person)||canDo(person,'files.download');
export const roleName=person=>person?.is_owner?ownerTitle:(person?.role_label||roleProfile(person).title);

export const canManageFormatRecords=person=>Boolean(person?.staff_access&&(person.is_owner||leadRoles.includes(person.role)&&!roleProfile(person).archived));
export const canManageStaff=person=>canManageFormatRecords(person)||Boolean(person?.staff_access&&person.role==='sousChef'&&!roleProfile(person).archived);
export const canManageProfiles=person=>Boolean(canManageStaff(person)||person?.profile_grant);

export function canChangeJournal(viewer,author,kind){
  return Boolean(viewer?.staff_access&&canParticipate(viewer)&&(viewer.is_owner||viewer.role==='manager'||
    viewer.id===author&&(kind==='writeoff'||kind==='invoices'&&canDo(viewer,'invoices.upload'))));
}
