import {roleProfile} from '../roles.js';
import {activeRoleSql} from './role-lifecycle.js';
// Bind the approved identity, role revision and selected format inside the mutation.
export const formatActor=`EXISTS(SELECT 1 FROM members p LEFT JOIN role_profiles actor_role ON actor_role.id=p.role
 WHERE p.id=? AND p.active_format=? AND p.role=? AND COALESCE(actor_role.version,0)=?
 AND EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)=? AND EXISTS(SELECT 1 FROM staff_registration sr WHERE sr.member_id=p.id AND sr.approval_status='approved') AND p.home_format IN ('brew','fest') AND p.role NOT IN ('assistant','removed') AND (p.role<>'member' OR p.role_confirmed=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)) AND (p.active_format=p.home_format OR p.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)) AND ${activeRoleSql('p.role')})`;
export const formatActorArgs=v=>[v.id,v.active_format,v.role,roleProfile(v).version,Number(Boolean(v.is_owner))];
export const formatManager=`(EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id) OR p.role IN ('manager','barChef','kitchenChef') AND ${activeRoleSql('p.role')})`;
