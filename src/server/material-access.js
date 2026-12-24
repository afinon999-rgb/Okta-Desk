import {canEditMaterials,canManageKitchenDocuments,materialWriterRoles,roleProfile} from '../roles.js';
import {validMaterialText} from '../material-text.js';
import {check,str} from './common.js';
import {brewMember} from './conversations.js';

const denied='Материалы могут менять владелец, управляющий, шефы и су-шеф с правом редактирования в этом отделе.';
export function canEditMaterial(viewer,area){
  return Boolean(viewer.staff_access&&viewer.active_format==='brew'&&viewer.role!=='assistant'&&canEditMaterials(viewer,area));
}
export function requireMaterialWriter(viewer,area,kind){
  check(canEditMaterial(viewer,area)&&(viewer.is_owner||!viewer.role?.startsWith('custom:')||['guide','checklist'].includes(kind)&&canManageKitchenDocuments(viewer,'kitchen-documents.manage',area,kind)),denied,403);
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
const customDocumentActor=(key,kinds=[])=>`EXISTS(SELECT 1 FROM members p JOIN role_profiles rp ON rp.id=p.role
  WHERE p.id=? AND p.role=? AND rp.version=? AND ?=0 AND ?=0 AND p.active_format='brew' AND ${brewMember}
    AND p.role GLOB 'custom:*' AND rp.lead=1 AND rp.area='kitchen'
    AND EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='${key}')
    ${kinds.map(kind=>`AND (NOT EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='document-kinds.v1') OR EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='document-kind.${kind}'))`).join(' ')}
    AND (NOT EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='material-reads.v1')
      OR EXISTS(SELECT 1 FROM json_each(rp.permissions) WHERE value='read.training.kitchen')))`;
export const documentWriterWhereFor=(...kinds)=>'('+materialWriterWhere+' OR '+customDocumentActor('kitchen-documents.manage',kinds)+')';
export const documentWriterWhere=documentWriterWhereFor('guide');
export const documentRemoverWhereFor=kindSql=>'('+materialRemoverWhere+' OR '+customDocumentActor('kitchen-documents.delete',kindSql?["'||"+kindSql+"||'"]:[])+')';
export const documentRemoverWhere=documentRemoverWhereFor();
export const documentWriterArgs=v=>[...materialWriterArgs(v),...materialWriterArgs(v)];
export const materialRemoverArgs=materialWriterArgs;
export async function recheckMaterialRemover(db,viewer,documents=false){
  const account=await db.prepare('SELECT '+(documents?documentRemoverWhere:materialRemoverWhere)+' AS active FROM members WHERE id=?').bind(...(documents?documentWriterArgs(viewer):materialRemoverArgs(viewer)),viewer.id).first();
  check(account,'Сотрудник не найден.',404);
  check(account.active,'Право удаления материалов изменилось. Обновите раздел.',403);
}
export async function recheckMaterialWriter(db,viewer,documents=false){
  const account=await db.prepare('SELECT '+(documents?documentWriterWhere:materialWriterWhere)+' AS active FROM members WHERE id=?').bind(...(documents?documentWriterArgs(viewer):materialWriterArgs(viewer)),viewer.id).first();
  check(account,'Сотрудник не найден.',404);
  check(account.active,denied,403);
}

export function materialBody(value,limit,allowTable=false){
  const body=str(value,100000,false);
  check(validMaterialText(body,limit,allowTable),'Проверьте объём текста и оформление материала.');
  return body;
}
