import {topicEmoji,commonChatId} from '../topics.js';

// The API materializes default emoji. Only built-in rooms receive the visual
// symbol treatment; saved custom emoji and user-created rooms keep their glyph.
const builtInRooms=new Set(['handover','bar','kitchen','announcements','service',commonChatId,'okta-cooks','lead:brew:news']);
export function chatSymbol(topic){
  if(!builtInRooms.has(topic.id)&&!topic.id?.startsWith('dept:'))return null;
  if(topic.emoji&&topic.emoji!==topicEmoji({...topic,emoji:null}))return null;
  if(topic.id==='handover')return 'handover';
  return topic.official?'announcement':({bar:'coffee',kitchen:'kitchen',service:'service'}[topic.area]||'conversation');
}
