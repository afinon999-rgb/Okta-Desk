// A company's role is separate from authorship of a private group.
export function groupRoster(topic,viewer,people=[]){
  if(!['private_group','group_topic'].includes(topic?.kind)||!topic.group_members?.includes(viewer?.id))return [];
  const directory=new Map(people.map(person=>[person.id,person]));
  return [...new Set(topic.group_members)].map(id=>({id,person:directory.get(id)||null,creator:id===topic.group_creator,admin:topic.group_admins?.includes(id)||false}));
}

export function groupActions(topic,viewer,target){
  if(!topic?.group_members?.includes(viewer?.id)||!topic.group_members.includes(target?.id)||target.id===viewer.id||target.id===topic.group_creator||target.is_owner)return [];
  const creator=topic.group_creator===viewer.id,admin=topic.group_admins?.includes(viewer.id),targetAdmin=topic.group_admins?.includes(target.id);
  return [...(viewer.is_owner||creator?[topic.group_admins?.includes(target.id)?'member':'admin']:[]),...(viewer.is_owner||['manager','barChef','kitchenChef'].includes(viewer.role)||((creator||admin)&&!targetAdmin)?['remove']:[])];
}
export function canInviteGroup(topic,viewer){return Boolean(topic?.group_members?.includes(viewer?.id)&&(topic.group_creator===viewer.id||topic.group_admins?.includes(viewer.id)));}
