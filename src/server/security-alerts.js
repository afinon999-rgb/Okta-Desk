import {ApiError,check,list} from './common.js';

const hour=3600000;
const oldestBucket=now=>Math.floor((now-30*24*hour)/hour);
const writeKinds={
  'home-materials':'materials','sticker':'files',
  role:'roles','role/profile':'roles','staff/decision':'accounts','staff/email-decision':'accounts','staff/application-edit':'accounts',
  'staff/email-link':'accounts','staff/email-dismiss':'accounts','account/delete':'accounts','account/staff-profile':'accounts',
  'grants/request':'assistants','grants/approve':'assistants','grants/reject':'assistants','grants/claim':'assistants','grants/revoke':'assistants',
  'grants/issue':'assistants','grants/reveal':'assistants','grants/save':'assistants','grants/replace':'assistants','grants/unlimit':'assistants','grants/delete':'assistants',
  topic:'topics','topic/order':'topics','topic/move':'topics','topic/pin':'topics','chat/moderation':'moderation',
  'message/news':'news',venue:'venues','schedule/save':'schedule',material:'materials','recipes/edit':'materials',
  'achievements/award':'achievements','achievements/start':'achievements',task:'tasks',removeTask:'tasks',
  'entry/begin':'files','entry/upload':'files','entry/publish':'files','entry/remove':'files',
  'security/read':'alerts'
};
const alertKinds=new Set([...Object.values(writeKinds),'bot_write','bot_command','file_signature']);
export function blockedBulletinWrite(message,status=403){
  return Object.assign(new ApiError(status,message),{securityKind:'news'});
}
export function blockedFileSignature(message){
  return Object.assign(new ApiError(415,message),{securityKind:'file_signature'});
}
export function deniedChange(method,action,error){
  if(!(error instanceof ApiError)||!['POST','PUT'].includes(method))return null;
  if(error.status===415&&error.securityKind==='file_signature')return 'file_signature';
  if(error.status===404&&error.securityKind==='news'&&['message','chat-file-message'].includes(action))return 'news';
  if(error.status!==403)return null;
  return error.securityKind==='news'?'news':Object.hasOwn(writeKinds,action)?writeKinds[action]:null;
}
// One unread item per verified actor, category, format and hour. Acknowledged groups
// stay read when retried in that hour. Only fixed category codes enter the journal.
export async function recordDenied(db,actorKind,id,workspace,kind,now=Date.now()){
  if(!id||!alertKinds.has(kind)||!['staff','bot'].includes(actorKind)||!['brew','fest'].includes(workspace))return;
  try{
    await db.batch([
      db.prepare('DELETE FROM security_alerts WHERE bucket<?').bind(oldestBucket(now)),
      db.prepare(`INSERT INTO security_alerts(bucket,kind,workspace,actor_kind,actor_id,first_at,last_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(bucket,actor_kind,actor_id,kind,workspace) DO UPDATE SET
        last_at=MAX(last_at,excluded.last_at),attempts=MIN(attempts+1,1000000)`)
        .bind(Math.floor(now/hour),kind,workspace,actorKind,id,now,now)
    ]);
  }catch{console.error('Could not persist owner security alert');}
}
function requireOwner(viewer){
  check(viewer.is_owner&&viewer.staff_access,'Уведомления безопасности доступны владельцу.',403);
}
export function countSecurityAlerts(db){
  return db.prepare('SELECT COUNT(*) AS unread FROM security_alerts WHERE seen=0 AND bucket>=?').bind(oldestBucket(Date.now()));
}
export async function securityPage(db,viewer,before){
  requireOwner(viewer);
  const cursor=before==null?Number.MAX_SAFE_INTEGER:Number(before);
  check(Number.isSafeInteger(cursor)&&cursor>0,'Неизвестная страница.');
  const rows=await list(db.prepare(`SELECT s.id,s.kind,s.workspace,s.actor_kind,COALESCE(m.name,g.name) actor_name,
      s.first_at,s.last_at,s.attempts,1-s.seen unread FROM security_alerts s
      LEFT JOIN members m ON s.actor_kind='staff' AND m.id=s.actor_id
      LEFT JOIN assistant_grants g ON s.actor_kind='bot' AND g.id=s.actor_id
      WHERE s.bucket>=? AND s.id<? ORDER BY s.id DESC LIMIT 21`).bind(oldestBucket(Date.now()),cursor));
  return {items:rows.slice(0,20),cursor:rows.length>20?rows[19].id:null};
}
export async function readSecurityAlerts(db,viewer,b){
  requireOwner(viewer);
  check(Array.isArray(b.ids)&&b.ids.length>0&&b.ids.length<=20&&b.ids.every(id=>Number.isSafeInteger(id)&&id>0),'Выберите уведомление.');
  await db.prepare('UPDATE security_alerts SET seen=1 WHERE seen=0 AND id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(b.ids)).run();
  return {};
}
