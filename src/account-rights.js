import {canDo,isLeader,roleProfile} from './roles.js';

export function canRemoveMember(viewer,member){
  if(!viewer||!member||member.is_owner||['assistant','removed'].includes(member.role))return false;
  if(viewer.id===member.id)return !viewer.is_owner;
  if(!viewer.staff_access||!member.home_format)return false;
  if(viewer.is_owner)return true;
  if(member.staff_approval&&member.staff_approval!=='approved')return false;
  if(!isLeader(viewer)||!canDo(viewer,'accounts.remove',member.role_area||roleProfile(member).area))return false;
  if(member.role==='manager'||(member.is_lead??roleProfile(member).lead)&&viewer.role!=='manager')return false;
  if(member.dual_access&&!viewer.dual_access)return false;
  return member.home_format===viewer.active_format||Boolean(member.dual_access);
}
