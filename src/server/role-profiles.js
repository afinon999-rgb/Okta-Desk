import {areas} from '../shared.js';
import {roleDisplayGroups,roleDisplayGroup,defaultRoles,ownerTitle,roleFunctions,signupRoles,leadershipPermissions,moderationPermissions,defaultModerationPermission,participationKey,defaultParticipation,materialReadKeys,sousChefPermissions} from '../roles.js';
import {check,changes,list,pick,str} from './common.js';

export function unpackRole(row){
  const {title_key,...profile}=row;
  const stored=JSON.parse(row.permissions);
  const permissions=stored.filter(key=>Object.hasOwn(roleFunctions,key)&&(row.lead||!leadershipPermissions.includes(key)||row.id==='sousChef'&&key==='materials.manage')&&(row.id!=='sousChef'||sousChefPermissions.includes(key)));
  // Older role profiles predate the schedule editor. Subsequent explicit revocations win.
  if(row.lead&&stored.includes('tasks.manage')&&!stored.includes('schedule.manage')&&!stored.includes('!schedule.manage'))permissions.push('schedule.manage');
  // Downloads were previously implicit for every leadership role.
  if(row.lead&&!stored.includes('files.download')&&!stored.includes('!files.download'))permissions.push('files.download');
  for(const key of moderationPermissions){
    if(defaultModerationPermission(key,row.id,row.lead)&&!stored.includes(key)&&!stored.includes('!'+key))permissions.push(key);
  }
  const participates=defaultParticipation(row.id)?!stored.includes('!'+participationKey):stored.includes(participationKey);
  const material_reads=stored.includes('material-reads.v1')?materialReadKeys.filter(key=>stored.includes('read.'+key)):null;
  const group=Object.keys(roleDisplayGroups).find(key=>stored.includes('display-group.'+key));
  return {...profile,lead:Boolean(row.lead),permissions,participates,...group&&{display_group:group},...(material_reads&&{material_reads})};
}
// Read the actor's current role in the same SQL statement that publishes a message.
export function participationSql(memberId){
  return `EXISTS (SELECT 1 FROM members actor LEFT JOIN role_profiles rp ON rp.id=actor.role WHERE actor.id=${memberId}
    AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||actor.id) OR
      CASE WHEN actor.role IN ('other','techSpecialist') THEN EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='${participationKey}')
      ELSE NOT EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='!${participationKey}') END))`;
}
export async function findRole(db,id){
  const row=await db.prepare('SELECT * FROM role_profiles WHERE id=?').bind(id).first();
  return row?unpackRole(row):Object.hasOwn(defaultRoles,id)?defaultRoles[id]:null;
}
export const roleRows=db=>db.prepare('SELECT * FROM role_profiles ORDER BY title');
export async function roleCatalog(db){return catalogFromRows(await list(roleRows(db)));}
export function catalogFromRows(rows){
  const profiles=new Map(Object.entries(defaultRoles));
  for(const row of rows)profiles.set(row.id,unpackRole(row));
  return Object.fromEntries(profiles);
}
export async function saveRoleProfile(db,viewer,b){
  check(viewer.is_owner,'Функции ролей настраивает владелец.',403);
  const id=str(b.id,90),title=str(b.title,64),area=pick(b.area,areas);
  check(Object.hasOwn(defaultRoles,id)||/^custom:[a-f0-9-]{36}$/.test(id),'Проверьте обозначение роли.');
  check(id!=='sousChef'||area==='kitchen','Для су-шефа доступно только направление «Кухня».');
  check(typeof b.lead==='boolean'&&Number.isSafeInteger(b.version)&&b.version>=0,'Откройте настройки роли заново.');
  check(Array.isArray(b.permissions)&&b.permissions.length<=Object.keys(roleFunctions).length&&b.permissions.every(key=>typeof key==='string'&&Object.hasOwn(roleFunctions,key)),'Неизвестная функция роли.');
  const catalog=await roleCatalog(db),current=catalog[id],permissions=[...new Set(b.permissions)].sort();
  check(id!=='sousChef'||permissions.every(key=>sousChefPermissions.includes(key)),'Су-шефу доступны только накладные и кухонные материалы.');
  check(b.material_reads===undefined||Array.isArray(b.material_reads)&&b.material_reads.every(key=>materialReadKeys.includes(key))&&b.material_reads.length<=materialReadKeys.length,'Проверьте направления просмотра материалов.');
  const group=b.display_group===undefined?current?.display_group:pick(b.display_group,roleDisplayGroups);
  const reads=b.material_reads===undefined?current?.material_reads:materialReadKeys.filter(key=>b.material_reads.includes(key));
  check(b.participates===undefined||typeof b.participates==='boolean','Проверьте режим участия сотрудника.');
  const participates=b.participates??current?.participates??defaultParticipation(id);
  check(b.lead||!permissions.includes('topics.create'),'Создавать темы могут только руководящие роли.');
  check(b.lead||!permissions.includes('schedule.manage'),'Составлять график смен могут только руководящие роли.');
  check(b.lead||!permissions.some(key=>moderationPermissions.includes(key)),'Управление аккаунтами и ограничениями в чате доступно только руководящим ролям.');
  check(b.lead||!permissions.some(key=>leadershipPermissions.includes(key)&&!(id==='sousChef'&&key==='materials.manage')),'Для выбранных функций нужна руководящая роль.');
  check(!Object.hasOwn(defaultRoles,id)||defaultRoles[id].lead===b.lead,'Для штатной должности выберите её установленный тип.');
  if(Object.hasOwn(signupRoles,id))check(title===signupRoles[id],'Названия ролей для регистрации фиксированы.');
  const comparable=value=>value.normalize('NFKC').toLocaleLowerCase('ru');
  check(comparable(title)!==comparable(ownerTitle),'Это название закреплено за владельцем кофейни.');
  check(!Object.values(catalog).some(role=>role.id!==id&&comparable(role.title)===comparable(title)),'Такое название роли уже есть.',409);
  const version=current?.version||0;
  if(version!==b.version){
    if(version===b.version+1&&current.title===title&&current.area===area&&current.lead===b.lead&&current.participates===participates&&roleDisplayGroup(current)===roleDisplayGroup({display_group:group,lead:b.lead})&&JSON.stringify(current.material_reads)===JSON.stringify(reads)&&JSON.stringify([...current.permissions].sort())===JSON.stringify(permissions))return {id,version};
    check(false,'Настройки изменились. Откройте роль заново.',409);
  }
  const stored=[...permissions];
  if(group)stored.push('display-group.'+group);
  if(reads)stored.push('material-reads.v1',...reads.map(key=>'read.'+key));
  if(participates!==defaultParticipation(id))stored.push((participates?'':'!')+participationKey);
  if(b.lead){
    for(const key of ['schedule.manage','files.download',...moderationPermissions])if(!permissions.includes(key))stored.push('!'+key);
  }
  const args=[title,comparable(title),area,Number(b.lead),JSON.stringify(stored)];
  const result=version?
    await db.prepare('UPDATE OR IGNORE role_profiles SET title=?,title_key=?,area=?,lead=?,permissions=?,version=version+1 WHERE id=? AND version=?').bind(...args,id,version).run():
    await db.prepare('INSERT OR IGNORE INTO role_profiles(title,title_key,area,lead,permissions,id,version) VALUES(?,?,?,?,?,?,1)').bind(...args,id).run();
  check(changes(result),'Настройки изменились. Откройте роль заново.',409);
  return {id,version:version+1};
}
export async function assignRole(db,viewer,b){
  check(viewer.is_owner,'Роли сотрудников назначает владелец.',403);
  const id=str(b.id,120),role=await findRole(db,str(b.role,90));
  check(role,'Выберите существующую роль.');
  check(id!==viewer.id,'Аккаунт владельца защищён.',403);
  if(b.dual_access!==undefined)check(typeof b.dual_access==='boolean','Проверьте доступ к форматам.');
  const dual=b.dual_access===undefined?null:Number(b.dual_access);
  const saved=await db.prepare(`UPDATE members SET role=?,role_confirmed=1,dual_access=COALESCE(?,dual_access),
    active_format=CASE WHEN ?=0 THEN home_format ELSE active_format END
    WHERE id=? AND role<>'assistant' AND home_format IS NOT NULL AND EXISTS(SELECT 1 FROM staff_registration sr WHERE sr.member_id=members.id AND sr.approval_status='approved') AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||members.id)`)
    .bind(role.id,dual,dual,id).run();
  check(changes(saved),'Аккаунт недоступен для изменения.',403);
  return {};
}
