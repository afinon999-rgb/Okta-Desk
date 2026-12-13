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
export const materialWriterWhere=`EXISTS(SELECT 1 FROM members p LEFT JOIN role_profiles rp ON rp.id=p.role
  WHERE p.id=? AND p.active_format='brew' AND p.role=? AND COALESCE(rp.version,0)=?
    AND CASE WHEN ?=1 THEN EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)
      WHEN rp.id IS NULL THEN ? AND p.role IN ('manager','barChef','kitchenChef','sousChef')
      ELSE ((p.role IN ('manager','barChef','kitchenChef') AND rp.lead=1) OR (p.role='sousChef' AND rp.lead=0))
        AND EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='materials.manage') END
    AND ${brewMember})`;
export function materialWriterArgs(viewer){
  return [viewer.id,viewer.role,roleProfile(viewer).version,Number(Boolean(viewer.is_owner)),Number(materialWriterRoles.includes(viewer.role))];
}
export const materialRemoverWhere=materialWriterWhere.slice(0,-1)+` AND (
  EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)
  OR rp.id IS NULL AND p.role IN ('manager','sousChef')
  OR rp.id IS NOT NULL AND (
    EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='materials.delete')
    OR p.role='sousChef' AND NOT EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='!materials.delete')
      AND EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='materials.manage')
  )))`;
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
