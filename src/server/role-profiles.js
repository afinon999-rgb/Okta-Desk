import {assignable,visibleRoles,localFormat,localAssignmentsSafe,staffAudit} from './staff-rights.js';
import {canManageStaff,roleProfile} from '../roles.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {activeRoleSql} from './role-lifecycle.js';
import {revokeGrants} from './staff-delegation.js';
import {areas} from '../shared.js';
import {documentKinds,documentKindsMarker,roleArchiveMarker,kitchenDocumentPermissions,roleDisplayGroups,roleDisplayGroup,defaultRoles,ownerTitle,roleFunctions,signupRoles,leadRoles,leadershipPermissions,moderationPermissions,defaultModerationPermission,participationKey,defaultParticipation,materialReadKeys,sousChefPermissions,extendedRolePermissions} from '../roles.js';
import {check,changes,list,pick,str} from './common.js';

export function unpackRole(row){
  const {title_key,...profile}=row;
  const stored=JSON.parse(row.permissions);
  const workspace=['brew','fest'].find(format=>stored.includes('workspace.'+format));
  if(workspace)profile.workspace=workspace;
  if(stored.includes('!'+participationKey))profile.communication_denied=true;
  if(stored.includes(roleArchiveMarker))return {...profile,lead:false,permissions:[],participates:false,material_reads:[],archived:true};
  const permissions=stored.filter(key=>(!kitchenDocumentPermissions.includes(key)||row.id.startsWith('custom:')&&row.lead&&row.area==='kitchen')&&Object.hasOwn(roleFunctions,key)&&(row.lead||!leadershipPermissions.includes(key)||row.id==='sousChef'&&['materials.manage','materials.delete'].includes(key))&&(row.id!=='sousChef'||sousChefPermissions.includes(key)));
  // Older role profiles predate the schedule editor. Subsequent explicit revocations win.
  if(row.lead&&stored.includes('tasks.manage')&&!stored.includes('schedule.manage')&&!stored.includes('!schedule.manage'))permissions.push('schedule.manage');
  // Downloads were previously implicit for every leadership role.
  if(row.lead&&!stored.includes('files.download')&&!stored.includes('!files.download'))permissions.push('files.download');
  // Before the independent switches, removal and these management rights followed the listed legacy capabilities.
  for(const key of extendedRolePermissions){
    if(stored.includes(key)||stored.includes('!'+key))continue;
    const inherited=key==='topics.delete'?row.lead:
      key==='tasks.delete'?Boolean(row.lead)&&permissions.includes('tasks.manage'):
      key==='materials.delete'?row.id==='sousChef'&&permissions.includes('materials.manage'):
      leadRoles.includes(row.id)&&row.lead;
    if(inherited)permissions.push(key);
  }
  for(const key of moderationPermissions){
    if(defaultModerationPermission(key,row.id,row.lead)&&!stored.includes(key)&&!stored.includes('!'+key))permissions.push(key);
  }
  const participates=defaultParticipation(row.id)?!stored.includes('!'+participationKey):stored.includes(participationKey);
  const document_kinds=stored.includes(documentKindsMarker)?documentKinds.filter(kind=>stored.includes('document-kind.'+kind)):null;
  const material_reads=stored.includes('material-reads.v1')?materialReadKeys.filter(key=>stored.includes('read.'+key)):null;
  const group=Object.keys(roleDisplayGroups).find(key=>stored.includes('display-group.'+key));
  return {...profile,...(document_kinds&&{document_kinds}),lead:Boolean(row.lead),permissions,participates,...group&&{display_group:group},...(material_reads&&{material_reads})};
}
// Read the actor's current role in the same SQL statement that publishes a message.
export const personalTextSql=`(p.role IN ('other','techSpecialist') AND ${activeRoleSql('p.role')}
  AND NOT EXISTS(SELECT 1 FROM role_profiles denied,json_each(denied.permissions) flag
    WHERE denied.id=p.role AND flag.value='!${participationKey}'))`;
export function participationSql(memberId){
  return `EXISTS (SELECT 1 FROM members actor LEFT JOIN role_profiles rp ON rp.id=actor.role WHERE actor.id=${memberId}
    AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||actor.id) OR
      CASE WHEN actor.role IN ('other','techSpecialist') THEN EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='${participationKey}')
      ELSE NOT EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='!${participationKey}') END))`;
}
export async function findRole(db,id){
  const row=await db.prepare('SELECT * FROM role_profiles WHERE id=?').bind(id).first();
  return row?(JSON.parse(row.permissions).includes(roleArchiveMarker)?null:unpackRole(row)):Object.hasOwn(defaultRoles,id)?defaultRoles[id]:null;
}
export const roleRows=db=>db.prepare('SELECT * FROM role_profiles ORDER BY title');
export async function roleAssignmentCounts(db){return Object.fromEntries((await list(db.prepare('SELECT role,count(*) count FROM members GROUP BY role'))).map(row=>[row.role,row.count]));}
export async function roleCatalog(db,format=null){
  const catalog=catalogFromRows(await list(roleRows(db)));
  return format?visibleRoles(catalog,format):catalog;
}
export function catalogFromRows(rows){
  const profiles=new Map(Object.entries(defaultRoles));
  for(const row of rows){if(JSON.parse(row.permissions).includes(roleArchiveMarker))profiles.delete(row.id);else profiles.set(row.id,unpackRole(row));}
  return Object.fromEntries(profiles);
}
export const archivedRolesFromRows=rows=>rows.filter(row=>JSON.parse(row.permissions).includes(roleArchiveMarker)).map(unpackRole);
export async function archivedRoles(db){return archivedRolesFromRows(await list(roleRows(db)));}
export async function saveRoleProfile(db,viewer,b){
  check(canManageStaff(viewer)&&(viewer.is_owner||/^custom:[a-f0-9-]{36}$/.test(b.id)),'Изменять можно только пользовательские роли своего формата.',403);
  check(b.permission_matrix===undefined||b.permission_matrix===2,'Обновите приложение перед изменением прав роли.');
  const id=str(b.id,90),title=str(b.title,64),area=pick(b.area,areas);
  check(Object.hasOwn(defaultRoles,id)||/^custom:[a-f0-9-]{36}$/.test(id),'Проверьте обозначение роли.');
  check(id!=='sousChef'||area==='kitchen','Для су-шефа доступно только направление «Кухня».');
  check(typeof b.lead==='boolean'&&Number.isSafeInteger(b.version)&&b.version>=0,'Откройте настройки роли заново.');
  check(Array.isArray(b.permissions)&&b.permissions.length<=Object.keys(roleFunctions).length&&b.permissions.every(key=>typeof key==='string'&&Object.hasOwn(roleFunctions,key)),'Неизвестная функция роли.');
  const storedRole=await db.prepare('SELECT title,title_key,permissions FROM role_profiles WHERE id=?').bind(id).first();
  check(!storedRole||!JSON.parse(storedRole.permissions).includes(roleArchiveMarker),'Сначала восстановите роль из архива.',409);
  const catalog=await roleCatalog(db),current=catalog[id],permissions=[...new Set(b.permissions)].sort();
  const workspace=localFormat(storedRole)||(!viewer.is_owner&&!storedRole?viewer.active_format:null);
  check(!workspace?viewer.is_owner:workspace===viewer.active_format,'Откройте настройки своего формата.',403);
  if(!viewer.is_owner){
    check(!b.lead||roleProfile(viewer).lead,'Назначение руководящих функций недоступно.',403);
    check(permissions.every(key=>roleProfile(viewer).permissions.includes(key)||current?.permissions.includes(key)),'Можно выдать только доступные вам функции.',403);
    check(!storedRole||await db.prepare(`SELECT 1 FROM role_profiles WHERE id=? AND ${localAssignmentsSafe}`).bind(id,viewer.id,viewer.active_format).first(),'Нельзя изменить роль владельца, свою или другого формата.',403);
  }
  // A client without the independent switches must preserve their effective values.
  if(b.permission_matrix!==2){
    for(const key of extendedRolePermissions){
      const inherited=current?current.permissions.includes(key):
        key==='topics.delete'?b.lead:
        key==='tasks.delete'?b.lead&&permissions.includes('tasks.manage'):
        key==='materials.delete'?id==='sousChef'&&permissions.includes('materials.manage'):
        leadRoles.includes(id)&&b.lead;
      const allowedType=b.lead||!leadershipPermissions.includes(key)||
        id==='sousChef'&&['materials.manage','materials.delete'].includes(key);
      if(inherited&&allowedType&&!permissions.includes(key))permissions.push(key);
    }
    permissions.sort();
  }
  check(id!=='sousChef'||permissions.every(key=>sousChefPermissions.includes(key)),'Для су-шефа здесь настраиваются накладные и кухонные материалы.');
  check(b.material_reads===undefined||Array.isArray(b.material_reads)&&b.material_reads.every(key=>materialReadKeys.includes(key))&&b.material_reads.length<=materialReadKeys.length,'Проверьте направления просмотра материалов.');
  const group=b.display_group===undefined?current?.display_group:pick(b.display_group,roleDisplayGroups);
  const reads=b.material_reads===undefined?current?.material_reads:materialReadKeys.filter(key=>b.material_reads.includes(key));
  check(b.participates===undefined||typeof b.participates==='boolean','Проверьте режим участия сотрудника.');
  const participates=b.participates??current?.participates??defaultParticipation(id);
  check(b.lead||!permissions.includes('topics.create'),'Создавать темы могут только руководящие роли.');
  check(b.lead||!permissions.includes('schedule.manage'),'Составлять график смен могут только руководящие роли.');
  check(b.lead||!permissions.some(key=>moderationPermissions.includes(key)),'Управление аккаунтами и ограничениями в чате доступно только руководящим ролям.');
  check(b.lead||!permissions.some(key=>leadershipPermissions.includes(key)&&!(id==='sousChef'&&['materials.manage','materials.delete'].includes(key))),'Для выбранных функций нужна руководящая роль.');
  check(!Object.hasOwn(defaultRoles,id)||defaultRoles[id].lead===b.lead,'Для штатной должности выберите её установленный тип.');
  if(Object.hasOwn(signupRoles,id))check(title===signupRoles[id],'Названия ролей для регистрации фиксированы.');
  const comparable=value=>value.normalize('NFKC').toLocaleLowerCase('ru');
  check(!/[\p{Cc}\p{Cf}]/u.test(title),'Уберите служебные символы из названия роли.');
  check(comparable(title)!==comparable(ownerTitle),'Это название закреплено за владельцем кофейни.');
  check(current?.title===title||!Object.values(catalog).some(role=>role.id!==id&&comparable(role.title)===comparable(title)),'Такое название роли уже есть.',409);
  check(b.document_kinds===undefined||b.document_kinds===null||Array.isArray(b.document_kinds)&&b.document_kinds.length<=documentKinds.length&&b.document_kinds.every(kind=>documentKinds.includes(kind)),'Проверьте виды кухонных документов.');
  const kinds=b.document_kinds===undefined?current?.document_kinds:b.document_kinds===null?undefined:documentKinds.filter(kind=>b.document_kinds.includes(kind));
  check(viewer.is_owner||JSON.stringify(kinds)===JSON.stringify(current?.document_kinds),'Виды кухонных документов настраивает только владелец.',403);
  if(kinds)check(id.startsWith('custom:')&&b.lead&&area==='kitchen','Виды документов настраивают у руководящей пользовательской роли кухни.');
  const scoped=permissions.filter(key=>kitchenDocumentPermissions.includes(key));
  const previousScoped=(current?.permissions||[]).filter(key=>kitchenDocumentPermissions.includes(key));
  check(viewer.is_owner||JSON.stringify(scoped.slice().sort())===JSON.stringify(previousScoped.slice().sort()),'Кухонные права пользовательской роли настраивает только владелец.',403);
  if(scoped.length){
    check(viewer.active_format==='brew'&&id.startsWith('custom:')&&b.lead&&area==='kitchen','Кухонные права доступны только руководящей пользовательской роли кухни в Окта-Брю.',403);
    check(!reads||reads.includes('training.kitchen'),'Для кухонных документов нужен просмотр «Обучение · Кухня».');
    check(viewer.is_owner||current?.lead===b.lead&&current?.area===area&&JSON.stringify(current?.material_reads)===JSON.stringify(reads),'Область кухонных прав изменяет только владелец.',403);
  }
  const version=current?.version||0;
  if(version!==b.version){
    if(version===b.version+1&&current.title===title&&current.area===area&&current.lead===b.lead&&current.participates===participates&&roleDisplayGroup(current)===roleDisplayGroup({display_group:group,lead:b.lead})&&JSON.stringify(current.document_kinds)===JSON.stringify(kinds)&&JSON.stringify(current.material_reads)===JSON.stringify(reads)&&JSON.stringify([...current.permissions].sort())===JSON.stringify(permissions))return {id,version};
    check(false,'Настройки изменились. Откройте роль заново.',409);
  }
  const stored=[...permissions,...(workspace?['workspace.'+workspace]:[])];
  for(const key of extendedRolePermissions)if(!permissions.includes(key))stored.push('!'+key);
  if(kinds)stored.push(documentKindsMarker,...kinds.map(kind=>'document-kind.'+kind));
  if(group)stored.push('display-group.'+group);
  if(reads)stored.push('material-reads.v1',...reads.map(key=>'read.'+key));
  if(participates!==defaultParticipation(id)||!participates&&(b.participates===false||current?.communication_denied))stored.push((participates?'':'!')+participationKey);
  if(b.lead){
    for(const key of ['schedule.manage','files.download',...moderationPermissions])if(!permissions.includes(key))stored.push('!'+key);
  }
  const titleKey=id==='sousChef'?' builtin-role:sousChef':storedRole?.title===title?storedRole.title_key:comparable(title);
  const args=[title,titleKey,area,Number(b.lead),JSON.stringify(stored)];
  const restricted=version&&!viewer.is_owner;
  const mutation=version?
    db.prepare('UPDATE OR IGNORE role_profiles SET title=?,title_key=?,area=?,lead=?,permissions=?,version=version+1 WHERE id=? AND version=? AND '+formatActor+(restricted?' AND '+localAssignmentsSafe:'')).bind(...args,id,version,...formatActorArgs(viewer),...(restricted?[viewer.id,viewer.active_format]:[])):
    db.prepare('INSERT OR IGNORE INTO role_profiles(title,title_key,area,lead,permissions,id,version) SELECT ?,?,?,?,?,?,1 WHERE '+formatActor).bind(...args,id,...formatActorArgs(viewer));
  const [result]=await db.batch([mutation,staffAudit(db,viewer,'role-save',id,version+1)]);
  check(changes(result),'Настройки изменились. Откройте роль заново.',409);
  return {id,version:version+1};
}
export async function assignRole(db,viewer,b){
  check(viewer.is_owner,'Для назначения должности откройте профиль сотрудника.',403);
  const id=str(b.id,120),role=await findRole(db,str(b.role,90));
  check(role,'Выберите существующую роль.');
  check(id!==viewer.id,'Собственную роль изменить нельзя.',403);
  if(b.dual_access!==undefined)check(typeof b.dual_access==='boolean','Проверьте доступ к форматам.');
  const dual=b.dual_access===undefined?null:Number(b.dual_access);
  const previous=await db.prepare('SELECT role,dual_access,home_format FROM members WHERE id=?').bind(id).first();
  check(!previous||assignable(role,previous.home_format,dual??previous.dual_access),'Выберите роль своего формата.',403);
  const revoke=previous&&(previous.role!==role.id||dual!==null&&dual!==previous.dual_access);
  const [saved]=await db.batch([db.prepare(`UPDATE members SET role=?,role_confirmed=1,dual_access=COALESCE(?,dual_access),
    active_format=CASE WHEN ?=0 THEN home_format ELSE active_format END
    WHERE id=? AND role<>'assistant' AND home_format IS NOT NULL AND EXISTS(SELECT 1 FROM staff_registration sr WHERE sr.member_id=members.id AND sr.approval_status='approved') AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||members.id)
    AND (?=1 OR members.home_format=? OR members.dual_access=1) AND (? IS NULL OR home_format=? AND COALESCE(?,dual_access)=0) AND ${activeRoleSql('?')} AND ${formatActor}`)
    .bind(role.id,dual,dual,id,Number(Boolean(viewer.is_owner)),viewer.active_format,role.workspace||null,role.workspace||null,dual,role.id,...formatActorArgs(viewer)),staffAudit(db,viewer,'role-assign',id,role.version),...(revoke?[revokeGrants(db,id)]:[])]);
  check(changes(saved),'Аккаунт недоступен для изменения.',403);
  return {};
}
