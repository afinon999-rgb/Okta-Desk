import {canDo,isLeader} from '../roles.js';
import {announcementRoom,newsDesk} from '../broadcast.js';
import {commonChatId} from '../topics.js';
export function chatRemovalKind(topic,viewer){
  if(topic.id===commonChatId)return 'common';
  if(topic.id==='okta-cooks')return null;
  if(topic.kind==='direct')return 'direct';
  if(topic.kind==='private_group'&&topic.group_creator===viewer.id||topic.kind==='group_topic'&&(topic.topic_creator===viewer.id||topic.group_creator===viewer.id))return 'delete';
  if(viewer.active_format!=='brew'||!isLeader(viewer)||!canDo(viewer,'topics.delete'))return null;
  if([announcementRoom,newsDesk].includes(topic.id))return 'news';
  return ['topic','department','lead'].includes(topic.kind)?'delete':null;
}
export function chatRemovalLabel(topic,kind){
  if(kind==='common')return topic.personal_hidden?'Вернуть в мои чаты':'Скрыть у меня';
  if(kind==='direct')return 'Скрыть личный чат';
  if(kind==='news')return topic.archived?'Вернуть тему в чаты':'Убрать тему из списка команды';
  return topic.kind==='private_group'?'Удалить группу для всех':'Удалить тему для всех';
}
