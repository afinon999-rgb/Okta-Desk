import {assignable,staffAudit,visibleRoles} from './staff-rights.js';
import {staffContactDirectory} from './staff-phone.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {activeRoleSql} from './role-lifecycle.js';
import {grantSql,revokeGrants} from './staff-delegation.js';
import {profileWorkplaces} from '../internal-workplaces.js';
import {roleOptionLabel,canManageProfiles,canManageStaff,ownerRoleId,ownerTitle} from '../roles.js';
import {genders,normalizeName,validBirthDate,validFullName} from '../registration.js';
import {avatarField,check,list,sha256,str} from './common.js';
import {roleAssignmentCounts,archivedRoles,findRole,roleCatalog} from './role-profiles.js';
import {validateWorkplaces} from './workspaces.js';

const people=`FROM members m JOIN staff_registration r ON r.member_id=m.id
  WHERE m.home_format IN ('brew','fest') AND m.role NOT IN ('assistant','removed')
  AND NOT EXISTS(SELECT 1 FROM board_entries WHERE id='staff-archive:'||m.id AND kind='staff-archive') AND r.approval_status IN ('approved','pending','declined')`;
const ownerMarker="EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)";
export const staffSnapshot=`json_array(m.name,m.role,m.home_format,m.dual_access,r.email,r.approval_status,
  r.full_name,r.birth_date,r.gender,r.workplace,r.workplace_name,r.extra_workplaces,r.owner_note,${ownerMarker},
  (SELECT id FROM board_entries WHERE kind='staff-history' AND branch=m.id AND title='staff-restore' ORDER BY rowid DESC LIMIT 1))`;

function requireTeamManager(viewer){
  check(canManageProfiles(viewer),'Анкеты сотрудников редактируют владелец, управляющий, шеф кухни, шеф бара и су-шеф своего формата.',403);
}
export async function ownerDirectory(env,viewer){
  check(viewer.staff_access,'Справочник доступен сотрудникам.',403);
  if(!canManageStaff(viewer))return staffContactDirectory(env.DB,viewer);
  const [members,role_catalog]=await Promise.all([list(env.DB.prepare(`SELECT m.id,m.name,m.role,m.home_format,m.dual_access,
    r.workplace_name,r.workplace,r.extra_workplaces,${ownerMarker} is_owner,${avatarField('m.id')} avatar_version ${people} AND r.approval_status='approved'
    AND (?=1 OR m.home_format=? OR m.dual_access=1 OR ${ownerMarker}) ORDER BY m.name COLLATE NOCASE`).bind(Number(Boolean(viewer.is_owner)),viewer.active_format)),roleCatalog(env.DB)]);
  const archived_roles=(await archivedRoles(env.DB)).filter(role=>role.workspace?role.workspace===viewer.active_format:viewer.is_owner);
  return {archived_roles,...(viewer.is_owner?{role_counts:await roleAssignmentCounts(env.DB)}:{}),
    role_catalog:visibleRoles(role_catalog,viewer.active_format),
    members:members.map(m=>({...profileWorkplaces(m),contact_available:Boolean(m.id===viewer.id||m.home_format===viewer.active_format||m.dual_access),
      role_label:m.is_owner?ownerTitle:role_catalog[m.role]?.title,dual_access:m.is_owner?1:m.dual_access}))};
}
async function readPerson(env,viewer,id){
  requireTeamManager(viewer);
  const row=await env.DB.prepare(`SELECT m.id,m.name,m.role,m.home_format,m.dual_access,
    r.email,r.full_name,r.birth_date,r.gender,r.workplace,r.workplace_name,r.extra_workplaces,r.owner_note,r.approval_status,
    ${avatarField('m.id')} avatar_version,${ownerMarker} is_owner,${staffSnapshot} snapshot ${people} AND m.id=?
    AND (?=1 OR m.home_format=?)`).bind(str(id,200),Number(Boolean(viewer.is_owner)),viewer.active_format).first();
  check(row,'Анкета недоступна.',404);
  check(viewer.is_owner||!row.is_owner,'Анкета владельца доступна только владельцу.',403);
  if(viewer.profile_grant&&!canManageStaff(viewer)){
    check(viewer.active_format==='brew'&&row.home_format==='brew'&&row.id!==viewer.id&&!row.is_owner&&row.role!=='manager','Анкета недоступна.',403);
    const area=viewer.role==='barChef'?'bar':'kitchen';
    check((await roleCatalog(env.DB))[row.role]?.area===area,'Анкета другого отдела недоступна.',403);
  }
  if(!viewer.is_owner){
    check(row.id!==viewer.id&&row.approval_status==='approved'&&!row.dual_access,'Эта анкета недоступна для изменения.',403);
  }
  const primary=row.email.toLowerCase()===(env.TEAM_OWNER_EMAIL||'').trim().toLowerCase();
  check(viewer.is_owner||!primary,'Анкета владельца недоступна.',403);
  const canAssign=canManageStaff(viewer)&&row.approval_status==='approved'&&!primary&&(viewer.is_owner||row.id!==viewer.id&&!row.is_owner);
  return {...row,is_self:row.id===viewer.id,can_assign:canAssign,can_manage_owner:Boolean(viewer.is_owner&&canAssign),can_view_owner_note:Boolean(viewer.is_owner),primary,revision:await sha256(row.snapshot)};
}
export async function ownerProfile(env,viewer,id){
  const {snapshot,is_owner,primary,owner_note,...person}=await readPerson(env,viewer,id);
  const roles=person.can_assign?Object.values(await roleCatalog(env.DB)).filter(role=>assignable(role,person.home_format,person.dual_access||is_owner)).map(role=>({id:role.id,title:roleOptionLabel(role)})):[];
  if(person.can_manage_owner)roles.unshift({id:ownerRoleId,title:ownerTitle});
  if(!viewer.is_owner)delete person.email;
  return {person:{...profileWorkplaces(person),...(viewer.is_owner?{owner_note}:{}),is_owner:Boolean(is_owner),dual_access:is_owner?1:person.dual_access},roles};
}

export async function saveOwnerProfile(env,viewer,b){
  const current=await readPerson(env,viewer,b.id);
  const allowed=['id','revision','name','full_name','birth_date','gender','workplace','workplaces'];
  if(viewer.is_owner)allowed.push('owner_note');
  if(current.can_assign)allowed.push('role',...(viewer.is_owner?['dual_access']:[]));
  if(current.can_manage_owner)allowed.push('owner_access');
  check(Object.keys(b).every(key=>allowed.includes(key)),'Переданы поля, закрытые для изменения.');
  const name=str(b.name,80),full=normalizeName(b.full_name),note=b.owner_note===undefined?current.owner_note:str(b.owner_note,1500,false)||null;
  check(!/[\p{Cc}\p{Cf}]/u.test(name),'Проверьте имя в команде.');
  check(validFullName(full),'Введите фамилию и имя. Отчество можно добавить при наличии.');
  check(validBirthDate(b.birth_date),'Укажите существующую дату рождения в прошлом или сегодня.');
  check(typeof b.gender==='string'&&Object.hasOwn(genders,b.gender),'Выберите значение в поле «Пол».');
  check(b.owner_access===undefined||typeof b.owner_access==='boolean','Проверьте доступ владельца.');
  check(b.role!==ownerRoleId||current.can_manage_owner,'Выберите существующую должность.');
  const owner=b.role===ownerRoleId||(b.owner_access===undefined?Boolean(current.is_owner):b.owner_access);
  check(owner||!current.primary,'Основной аккаунт владельца нельзя лишить этой роли.',409);
  let place=current.workplace,placeName=current.workplace_name,extra=current.extra_workplaces;
  if(b.workplaces!==undefined||b.workplace!==undefined&&b.workplace!==place){
    ({workplace:place,workplace_name:placeName,extra}=await validateWorkplaces(env.DB,current.home_format,b,profileWorkplaces(current).workplaces));
  }
  const role=b.role===ownerRoleId||b.role===undefined?current.role:str(b.role,90);
  const targetRole=await findRole(env.DB,role);
  check(targetRole,'Выберите существующую должность.');
  check(b.dual_access===undefined||typeof b.dual_access==='boolean','Проверьте доступ к форматам.');
  const dual=owner?1:b.dual_access===undefined?current.dual_access:Number(b.dual_access);
  check(assignable(targetRole,current.home_format,dual),'Выберите роль своего формата.',403);
  const conflict='Анкету уже изменили. Откройте её заново, чтобы увидеть актуальные данные.';
  check(typeof b.revision==='string'&&/^[a-f0-9]{64}$/.test(b.revision),'Откройте анкету заново.');
  if(current.name===name&&current.full_name===full&&current.birth_date===b.birth_date&&current.gender===b.gender&&
    current.workplace===place&&current.workplace_name===placeName&&current.extra_workplaces===extra&&current.owner_note===note&&current.role===role&&current.dual_access===dual&&Boolean(current.is_owner)===owner)return {};
  check(b.revision===current.revision,conflict,409);
  const ownerMarker='owner/'+current.id;
  // Recheck a grant present when editing started, even if a fixed role would now suffice.
  const delegated=viewer.profile_grant&&!viewer.is_owner;
  const writeGuard=delegated?' AND '+grantSql('profiles'):'';
  const statements=[
    env.DB.prepare(`UPDATE staff_registration SET full_name=?,birth_date=?,gender=?,workplace=?,workplace_name=?,extra_workplaces=?,owner_note=?
      WHERE member_id=? AND (SELECT ${staffSnapshot} ${people} AND m.id=?)=?${writeGuard} AND ${formatActor} AND ${activeRoleSql('?')} AND COALESCE((SELECT version FROM role_profiles WHERE id=?),0)=?`)
      .bind(full,b.birth_date,b.gender,place,placeName,extra,note,current.id,current.id,current.snapshot,...(delegated?[viewer.id]:[]),...formatActorArgs(viewer),role,role,targetRole.version),
    env.DB.prepare(`UPDATE members SET name=?,role=?,dual_access=?,active_format=CASE
      WHEN dual_access=1 AND ?=0 AND ?=1 THEN home_format ELSE active_format END WHERE id=? AND changes()=1`)
      .bind(name,role,dual,dual,Number(current.can_assign),current.id)
  ];
  if(owner&&!current.is_owner)statements.push(env.DB.prepare('INSERT OR IGNORE INTO settings(id) SELECT ? WHERE changes()=1').bind(ownerMarker));
  if(!owner&&current.is_owner)statements.push(env.DB.prepare(`DELETE FROM settings WHERE id=? AND changes()=1
    AND EXISTS(SELECT 1 FROM settings other WHERE other.id LIKE 'owner/%' AND other.id<>?)`).bind(ownerMarker,ownerMarker));
  statements.push(staffAudit(env.DB,viewer,'profile-save',current.id,current.revision));
  if(role!==current.role||dual!==current.dual_access||owner!==Boolean(current.is_owner))statements.push(revokeGrants(env.DB,current.id));
  const [updated,member,ownerChanged]=await env.DB.batch(statements);
  check(updated.meta.changes===1&&member.meta.changes===1,conflict,409);
  if(owner!==Boolean(current.is_owner))check(ownerChanged.meta.changes===1,owner?'Не удалось назначить владельца. Откройте анкету заново.':'В приложении должен остаться хотя бы один другой владелец.',409);
  return {};
}
