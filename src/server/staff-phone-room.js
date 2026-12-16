import {chatAudience} from './conversations.js';
export async function roomContactMember(db,viewer,topic,id){
  // chatAudience predicates use the candidate alias p; accessibleTopic has checked the caller.
  return db.prepare('SELECT p.id FROM topics t CROSS JOIN members p WHERE t.id=? AND p.id=? AND ' +chatAudience).bind(topic,id).first();
}
