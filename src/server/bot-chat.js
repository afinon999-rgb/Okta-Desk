import {commonChatId} from '../topics.js';

const approved=column=>`EXISTS(SELECT 1 FROM staff_registration a WHERE a.member_id=${column} AND a.approval_status='approved')`;
export const approvedGrant=alias=>approved(alias+'.approved_by')+' AND '+approved(alias+'.requested_by');
export const readableBot=`t.id<>'${commonChatId}' AND g.channel='api' AND g.status='active' AND g.expires_at>(julianday('now')-2440587.5)*86400000
 AND ${approvedGrant('g')} AND EXISTS (SELECT 1 FROM json_each(g.scopes) WHERE value=CASE
 WHEN t.kind='lead' THEN 'chat.lead.read' WHEN t.kind='topic' AND t.department_access IS NULL THEN 'chat.read' END)`;
export function roomBots(db,workspace,topic){
  return db.prepare(`SELECT 'assistant/'||g.id id,'🤖 '||g.name name,'assistant' role FROM assistant_grants g
    JOIN topics t ON t.id=? AND t.workspace=g.workspace WHERE g.workspace=? AND ${readableBot} ORDER BY g.name,g.id`).bind(topic,workspace);
}
export const replyJoin=" LEFT JOIN board_entries reply ON reply.id='chat-reply:'||m.token AND reply.kind='chat-reply' LEFT JOIN messages original ON original.seq=CAST(reply.body AS INTEGER) AND original.topic_id=m.topic_id AND (original.region IN ('both','global') OR original.region=m.region) ";
export const replyColumns=",original.seq reply_to,CASE WHEN original.seq IS NOT NULL THEN CAST(NULLIF(reply.area,'') AS INTEGER) END reply_part,CASE WHEN original.seq IS NOT NULL THEN COALESCE(NULLIF(reply.title,''),substr(original.body,1,200)) END reply_quote,(SELECT name FROM members WHERE id=original.author) reply_name";
export function recordReply(db,token,parent,part='',label=''){
  return db.prepare(`INSERT OR IGNORE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    SELECT 'chat-reply:'||m.token,'chat-reply',?,t.id,'',?,CAST(o.seq AS TEXT),m.author,m.created_at,'ready','',t.workspace
    FROM messages m JOIN topics t ON t.id=m.topic_id JOIN messages o ON o.topic_id=t.id AND o.seq=?
    WHERE m.token=? AND changes()=1 AND (o.region IN ('both','global') OR o.region=m.region)`).bind(String(part),label,parent,token);
}

export function botMessagePage(rows,grantId){
  return rows.slice(0,50).reverse().map(row=>{
    const mentions=JSON.parse(row.mentions||'[]');
    return {...row,mentions,mentioned_me:mentions.some(item=>item.id==='assistant/'+grantId)};
  });
}
