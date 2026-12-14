import {canEditMaterials,materialWriterRoles,roleProfile} from '../roles.js';
import {validMaterialText} from '../material-text.js';
import {check,str} from './common.js';
import {brewMember} from './conversations.js';

const denied='Материалы могут менять владелец, управляющий, шефы и су-шеф с правом редактирования в этом отделе.';
export function canEditMaterial(viewer,area){
  return Boolean(viewer.staff_access&&viewer.active_format==='brew'&&viewer.role!=='assistant'&&canEditMaterials(viewer,area));
}
export function requireMaterialWriter(viewer,area){
  check(canEditMaterial(viewer,area),denied,403);
}
// Used after the department and permission check, including when file inspection or
// another request allowed registration, workspace, role or permission changes.
const materialActorWhere=`EXISTS(SELECT 1 FROM members p LEFT JOIN role_profiles rp ON rp.id=p.role
  WHERE p.id=? AND p.active_format='brew' AND p.role=? AND COALESCE(rp.version,0)=?
    AND ${brewMember} AND CASE WHEN ?=1 THEN EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)`;
const configuredMaterialRole="((p.role IN ('manager','barChef','kitchenChef') AND rp.lead=1) OR (p.role='sousChef' AND rp.lead=0))";
export const materialWriterWhere=materialActorWhere+`
  WHEN rp.id IS NULL THEN ? AND p.role IN ('manager','barChef','kitchenChef','sousChef')
  ELSE ${configuredMaterialRole} AND EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='materials.manage') END)`;
export function materialWriterArgs(viewer){
  return [viewer.id,viewer.role,roleProfile(viewer).version,Number(Boolean(viewer.is_owner)),Number(materialWriterRoles.includes(viewer.role))];
}
export const materialRemoverWhere=materialActorWhere+`
  WHEN rp.id IS NULL THEN ? AND p.role IN ('manager','sousChef')
  ELSE ${configuredMaterialRole} AND (
    EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='materials.delete')
    OR p.role='sousChef' AND NOT EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='!materials.delete')
      AND EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='materials.manage')
  ) END)`;
export const materialRemoverArgs=materialWriterArgs;
export async function recheckMaterialRemover(db,viewer){
  const account=await db.prepare('SELECT '+materialRemoverWhere+' AS active FROM members WHERE id=?').bind(...materialRemoverArgs(viewer),viewer.id).first();
  check(account,'Сотрудник не найден.',404);
  check(account.active,'Право удаления материалов изменилось. Обновите раздел.',403);
}
export async function recheckMaterialWriter(db,viewer){
  const account=await db.prepare('SELECT '+materialWriterWhere+' AS active FROM members WHERE id=?').bind(...materialWriterArgs(viewer),viewer.id).first();
  check(account,'Сотрудник не найден.',404);
  check(account.active,denied,403);
}

export function materialBody(value,limit,allowTable=false){
  const body=str(value,100000,false);
  check(validMaterialText(body,limit,allowTable),'Проверьте объём текста и оформление материала.');
  return body;
}
