import {isLeader,leadRoles} from '../roles.js';
import {check,changes,list,str} from './common.js';
import {uuid} from './media.js';
import {deliverNoteNotice} from './push.js';
import {pushTargets} from './android-push.js';

function leader(viewer){check(viewer.staff_access&&isLeader(viewer),'Личные записи доступны руководству.',403);}
const record=(db,author,id)=>db.prepare('SELECT id,body,due_at,done,version FROM personal_notes WHERE author=? AND id=?').bind(author,id).first();
export function dueNoteCount(db,viewer){
  return db.prepare('SELECT COUNT(*) AS n FROM personal_notes WHERE author=? AND done=0 AND due_at<=?').bind(viewer.id,Date.now()).first('n');
}
export async function listNotes(db,viewer,params){
  leader(viewer);
  if(params.has('id')){
    const item=await record(db,viewer.id,uuid(params.get('id')));
    check(item,'Запись недоступна.',404);
    return {item};
  }
  const done=params.get('done')==='1'?1:0,offset=Number(params.get('offset')||0);
  check(Number.isSafeInteger(offset)&&offset>=0,'Неизвестная страница.');
  const rows=await list(db.prepare(`SELECT id,body,due_at,done,version,created_at,updated_at FROM personal_notes
    WHERE author=? AND done=? ORDER BY ${done?'updated_at DESC':'due_at IS NULL,due_at,updated_at DESC'},id LIMIT 31 OFFSET ?`).bind(viewer.id,done,offset));
  return {items:rows.slice(0,30),next:rows.length>30?offset+30:null};
}
export async function writeNote(db,viewer,b){
  leader(viewer);
  const id=uuid(b.id),v=b.version,now=Date.now();
  check(Number.isSafeInteger(v)&&v>=0,'Откройте запись заново.');
  const previous=await record(db,viewer.id,id);
  if(b.action==='delete'){
    if(!previous)return {};
    const saved=await db.prepare('DELETE FROM personal_notes WHERE author=? AND id=? AND version=?').bind(viewer.id,id,v).run();
    check(changes(saved),'Запись изменилась. Обновите список.',409);return {};
  }
  check(b.action==='save'||b.action==='done','Неизвестное действие.');
  if(b.action==='done')check(typeof b.done==='boolean'&&v>0,'Проверьте состояние записи.');
  const body=b.action==='save'?str(b.body,3000):previous?.body,due=b.action==='save'?(b.due_at??null):previous?.due_at;
  if(b.action==='save'&&due!==null)check(Number.isSafeInteger(due)&&due>0&&due<8640000000000000&&due%60000===0,'Проверьте дату и время.');
  const done=b.action==='done'?Number(b.done):previous?.done||0;
  if(previous&&previous.body===body&&previous.due_at===due&&previous.done===done&&
    (previous.version===v+1||previous.version===v))return {id,version:previous.version};
  check(due==null||previous?.due_at===due||due>=Math.floor(now/60000)*60000,'Выберите предстоящее время напоминания.');
  const next=due!==null&&!done&&due>=Math.floor(now/60000)*60000?due:null;
  if(v===0){
    check(b.action==='save','Откройте запись заново.');
    const saved=await db.prepare('INSERT OR IGNORE INTO personal_notes(id,author,body,due_at,next_push,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .bind(id,viewer.id,body,due,next,now,now).run();
    if(changes(saved))return {id,version:1};
  }else{
    check(previous,'Запись недоступна.',404);
    const saved=await db.prepare(`UPDATE personal_notes SET body=?,next_push=CASE WHEN due_at IS ? AND done=? THEN next_push ELSE ? END,
      due_at=?,done=?,updated_at=?,version=version+1 WHERE author=? AND id=? AND version=?`).bind(body,due,done,next,due,done,now,viewer.id,id,v).run();
    if(changes(saved))return {id,version:v+1};
  }
  const current=await record(db,viewer.id,id);
  check(current?.version===v+1&&current.body===body&&current.due_at===due&&current.done===done,'Запись изменилась. Обновите список.',409);
  return {id,version:current.version};
}
const leaderDefaults=leadRoles.map(()=>'?').join(',');
export async function dispatchNoteReminders(env,origin,now=Date.now(),send=fetch){
  const db=env.DB,lease=now+5*60000;
  await db.prepare("DELETE FROM settings WHERE id LIKE 'note-push/%' AND CAST(substr(id,11,16) AS INTEGER)<?").bind(now-86400000).run();
  const rows=await list(db.prepare('SELECT id,author,due_at FROM personal_notes WHERE next_push<=? ORDER BY next_push LIMIT 30').bind(now));
  for(const row of rows){
    const claim=await db.prepare('UPDATE personal_notes SET next_push=? WHERE id=? AND done=0 AND due_at=? AND next_push<=?').bind(lease,row.id,row.due_at,now).run();
    if(!changes(claim))continue;
    // Check approval and the current role again at delivery time.
    const devices=await list(db.prepare(`SELECT d.* FROM personal_notes n JOIN members m ON m.id=n.author JOIN staff_registration sr ON sr.member_id=m.id
      JOIN ${pushTargets(env)} d ON d.member_id=m.id LEFT JOIN role_profiles rp ON rp.id=m.role
      WHERE n.id=? AND n.next_push=? AND n.done=0 AND sr.approval_status='approved'
      AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id) OR COALESCE(rp.lead,m.role IN (${leaderDefaults})))`).bind(row.id,lease,...leadRoles));
    const sent=await deliverNoteNotice(env,origin,devices,row.id,send);
    if(sent||row.due_at<now-86400000)await db.prepare('UPDATE personal_notes SET next_push=NULL WHERE id=? AND next_push=? AND due_at=?')
      .bind(row.id,lease,row.due_at).run();
  }
}
