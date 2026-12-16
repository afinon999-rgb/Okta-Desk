// A company's role is separate from authorship of a private group.
export function groupRoster(topic,viewer,people=[]){
  if(!['private_group','group_topic'].includes(topic?.kind)||!topic.group_members?.includes(viewer?.id))return [];
  const directory=new Map(people.map(person=>[person.id,person]));
  return [...new Set(topic.group_members)].map(id=>({id,person:directory.get(id)||null,creator:id===topic.group_creator}));
}
