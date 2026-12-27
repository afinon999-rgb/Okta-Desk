import {roleArchiveMarker} from '../roles.js';

// Role scope markers are immutable and are never interpreted as capabilities.
export const localFormat=row=>row&&['brew','fest'].find(format=>JSON.parse(row.permissions).includes('workspace.'+format));
export const visibleRoles=(catalog,format)=>Object.fromEntries(Object.entries(catalog).filter(([,r])=>!r.workspace||r.workspace===format));
export const assignable=(role,home,dual)=>Boolean(role&&(!role.workspace||role.workspace===home&&!dual));
export const localAssignmentsSafe=`NOT EXISTS(SELECT 1 FROM members assigned WHERE assigned.role=role_profiles.id
  AND (assigned.id=? OR assigned.home_format IS NOT ? OR assigned.dual_access=1
    OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||assigned.id)))`;
// Immediately after the guarded mutation. No profile contents in the audit trail.
export function staffAudit(db,v,action,id,revision){
  return db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    SELECT ?,'staff-history','all',?,'',?,'',?,?,'private',?,? WHERE changes()=1`)
    .bind('staff-history:'+crypto.randomUUID(),id,action,v.id,Date.now(),String(revision),v.active_format);
}

export const activeRoleSql=role=>`NOT EXISTS(SELECT 1 FROM role_profiles archived_role,json_each(archived_role.permissions) archived_flag WHERE archived_role.id=${role} AND archived_flag.value='${roleArchiveMarker}')`;
