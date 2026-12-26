import {formatActor,formatActorArgs} from './format-rights.js';
import {localFormat,staffAudit} from './staff-rights.js';
import {canManageStaff} from '../roles.js';
import {cafeDay,dayDelta} from '../shared.js';
import {roleArchiveMarker,defaultRoles} from '../roles.js';
import {check,changes,str} from './common.js';

// Marker is metadata, never a roleFunction or an assignable permission.
export {activeRoleSql} from './staff-rights.js';
const matrixScope=alias=>`${alias}.workspace='brew' AND ${alias}.kind='payroll-matrix'`;
const latest=alias=>`NOT EXISTS(SELECT 1 FROM board_entries newer WHERE ${matrixScope('newer')} AND newer.day=${alias}.day AND json_extract(newer.body,'$.version')>json_extract(${alias}.body,'$.version'))`;
const active=alias=>`COALESCE(json_extract(${alias}.body,'$.active'),1)<>0`;
export const roleUsageSql=(role,week)=>[
 [`EXISTS(SELECT 1 FROM board_entries WHERE kind='staff-archive' AND title=${role})`,'Роль назначена сотруднику в архиве. Сначала восстановите его профиль.'],
 [`EXISTS(SELECT 1 FROM members WHERE role=${role})`,'Роль назначена аккаунту. Сначала измените назначение.'],
 [`EXISTS(SELECT 1 FROM staff_registration WHERE approval_status IN ('pending','declined') AND approved_role=${role})`,'Роль указана в заявке. Сначала измените её в заявке.'],
 [`EXISTS(SELECT 1 FROM tasks WHERE audience=${role})`,'Роль используется в задаче. Сначала измените получателя задачи.'],
 [`EXISTS(SELECT 1 FROM board_entries matrix,json_each(json_extract(matrix.body,'$.rules.roles')) matrix_role WHERE ${matrixScope('matrix')} AND ${latest('matrix')} AND ${active('matrix')} AND matrix_role.value=${role}
   AND (matrix.day>=${week} OR NOT EXISTS(SELECT 1 FROM board_entries later WHERE ${matrixScope('later')} AND ${latest('later')} AND ${active('later')} AND later.day>matrix.day AND later.day<=${week})))`,'Роль используется в действующей или будущей матрице зарплаты. Сначала измените матрицу.']
];
function openWeek(now){
 const day=cafeDay(now),weekday=new Date(day+'T12:00:00Z').getUTCDay(),saturday=dayDelta(day,-((weekday+1)%7));
 return now<Date.parse(saturday+'T15:00:00+03:00')?dayDelta(saturday,-7):saturday;
}
export async function setRoleArchived(db,viewer,b,now=Date.now()){
 check(canManageStaff(viewer)&&(viewer.is_owner||b.id?.startsWith?.('custom:')),'Архив доступен для пользовательских ролей своего формата.',403);
 check(Object.keys(b).every(key=>['id','version','archived','confirm_title','confirm_type'].includes(key)),'Передайте только действие архива.');
 const id=str(b.id,90);
 check(id==='sousChef'||/^custom:[a-f0-9-]{36}$/.test(id),'Эту штатную роль нельзя архивировать.',403);
 check(typeof b.archived==='boolean'&&Number.isSafeInteger(b.version)&&b.version>=0,'Откройте актуальные настройки роли.');
 const row=await db.prepare('SELECT * FROM role_profiles WHERE id=?').bind(id).first();
 const workspace=localFormat(row);
 check(workspace?workspace===viewer.active_format:viewer.is_owner,'Архив доступен для пользовательских ролей своего формата.',403);
 const current=row||defaultRoles[id];check(current,'Роль недоступна.',404);
 const type=id==='sousChef'?'Штатная роль':'Пользовательская роль';
 check(b.confirm_title===current.title&&b.confirm_type===type,'Подтвердите точное название и тип роли.');
 check((row?.version||0)===b.version,'Роль уже изменена. Откройте её заново.',409);
 const stored=row?JSON.parse(row.permissions):[...current.permissions];
 const archived=stored.includes(roleArchiveMarker);
 if(archived===b.archived)return {id,version:b.version,archived};
 const week=openWeek(now),usage=roleUsageSql('candidate.id','candidate.week');
 // Read a non-identifying reason, then repeat every guard in the write itself.
 if(b.archived){
   const blocked=await db.prepare(`WITH candidate AS (SELECT ? id,? week) SELECT ${usage.map(([sql],i)=>`${sql} used${i}`).join(',')} FROM candidate`).bind(id,week).first();
   for(let i=0;i<usage.length;i++)check(!blocked['used'+i],usage[i][1],409);
 }
 const permissions=JSON.stringify(b.archived?[...stored,roleArchiveMarker]:stored.filter(key=>key!==roleArchiveMarker));
 const ownerGuard=formatActor;
 const unused=alias=>b.archived?roleUsageSql(alias,"'"+week+"'").map(([sql])=>`NOT (${sql})`).join(' AND '):'1';
 const mutation=row?db.prepare(`UPDATE role_profiles SET permissions=?,version=version+1
   WHERE id=? AND version=? AND ${ownerGuard} AND ${unused('role_profiles.id')}`).bind(permissions,id,b.version,...formatActorArgs(viewer)):
   db.prepare(`INSERT OR IGNORE INTO role_profiles(id,title,title_key,area,lead,permissions,version)
   SELECT ?,?,?,?,?,?,1 FROM (SELECT ? id) candidate WHERE ${ownerGuard} AND ${unused('candidate.id')}`).bind(id,current.title,id==='sousChef'?' builtin-role:sousChef':current.title.normalize('NFKC').toLocaleLowerCase('ru'),current.area,Number(current.lead),permissions,id,...formatActorArgs(viewer));
 const [result]=await db.batch([mutation,staffAudit(db,viewer,b.archived?'role-archive':'role-restore',id,b.version+1)]);
 check(changes(result),'Роль изменилась или уже используется. Откройте настройки заново.',409);
 return {id,version:b.version+1,archived:b.archived};
}
