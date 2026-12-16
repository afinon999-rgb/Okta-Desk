
export function canRemoveMember(viewer,member){
  if(!viewer||!member||member.is_owner||['assistant','removed'].includes(member.role))return false;
  if(viewer.id===member.id||!viewer.staff_access||!member.home_format)return false;
  if(member.staff_approval&&member.staff_approval!=='approved')return false;
  if(!viewer.is_owner&&!['manager','barChef','kitchenChef'].includes(viewer.role))return false;
  return member.home_format===viewer.active_format;
}
