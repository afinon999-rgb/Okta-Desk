import {canChangeJournal} from '../roles.js';
import {prepWorkplace,trainingWorkplace} from '../internal-workplaces.js';
import {invoicePayments} from '../collections.js';
import {validDay} from '../shared.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {check,sha256,str} from './common.js';

function point(branch,invoice){
  const venue=`EXISTS(SELECT 1 FROM venues point WHERE point.workspace=board_entries.workspace AND point.id=${branch}
    ${invoice?"AND (point.tasks_only=0 OR point.workspace='brew' AND point.id='"+prepWorkplace.id+"')":''})`;
  return invoice?`((workspace='brew' AND ${branch}='${trainingWorkplace.id}') OR ${venue})`:venue;
}
export const invoicePoint=point('branch',true);

function invoiceFields(input,row){
  const {branch,day,payment}=input;
  check(validDay(day),'Выберите дату накладной.');
  check(payment===undefined||typeof payment==='string'&&Object.hasOwn(invoicePayments,payment),'Выберите статус оплаты накладной.');
  return {branch,day,area:payment??row.area,title:str(input.title,120,false),body:str(input.body,16000,false)};
}
function snapshot(row){
  const {branch,day,author,created_at,status,signature:revision}=row;
  return {branch,day,author,created_at,status,revision,...row.kind==='writeoff'?
    {item:row.title,data:JSON.parse(row.body)}:{payment:row.area,title:row.title,body:row.body}};
}

// Keep the original row and uploads. Each revision owns one immutable change
// record. A duplicate request must still be authorized and match the current row.
export async function changeJournal(db,v,id,kind,action,input,writeoff){
  const invoice=kind==='invoices',restore=action==='restore',edit=action==='edit';
  const archive=invoice?'invoice-archive':'writeoff-archive';
  const row=await db.prepare('SELECT * FROM board_entries WHERE id=? AND workspace=? AND kind=?').bind(id,v.active_format,kind).first();
  check(row&&v.locations.some(p=>p.id===row.branch),'Документ недоступен в этой точке.',404);
  check(restore?invoice&&v.is_owner:canChangeJournal(v,row.author,kind),'Недостаточно прав для изменения записи.',403);
  const fields=edit?(invoice?['branch','day','title','body','payment']:['branch','item','quantity','unit','reason']):[];
  check(Object.keys(input).every(k=>['id','revision',...fields].includes(k)),'Переданы поля, закрытые для изменения.');
  check(typeof input.revision==='string'&&input.revision.length<=128,'Откройте актуальную версию записи.',409);
  const patch=edit?(invoice?invoiceFields(input,row):writeoff):{};
  const next={...row,...patch,status:action==='remove'?archive:'ready'};
  check(v.locations.some(p=>p.id===next.branch),'Выберите доступную точку.');
  const revision=await sha256(JSON.stringify([id,v.id,input.revision,action,patch]));
  const history=invoice?'invoice-history':'writeoff-history',key=history+':'+id+':'+revision;
  const guard=`id=? AND kind=? AND workspace=? AND author=? AND ${point('branch',invoice)} AND ${formatActor}`;
  const args=[id,kind,v.active_format,row.author,...formatActorArgs(v)];
  const target=point('?',invoice),destination=invoice?[next.branch,next.branch]:[next.branch];
  const mutation=edit?
    db.prepare(`UPDATE board_entries SET branch=?,day=?,area=?,title=?,body=?,signature=? WHERE ${guard}
      AND status='ready' AND signature=? AND branch=? AND ${target}`)
      .bind(next.branch,next.day,next.area,next.title,next.body,revision,...args,input.revision,row.branch,...destination):
    db.prepare(`UPDATE board_entries SET status=?,signature=? WHERE ${guard} AND status=? AND signature=? AND branch=?`)
      .bind(next.status,revision,...args,restore?archive:'ready',input.revision,row.branch);
  const detail=JSON.stringify({before:snapshot(row),after:snapshot({...next,signature:revision})});
  const [changed]=await db.batch([mutation,
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT ?,?,?,id,day,'',?,?,?,'ready',signature,workspace FROM board_entries WHERE id=? AND changes()=1`)
      .bind(key,history,action,detail,v.id,Date.now(),id)]);
  if(!changed.meta.changes){
    check(await db.prepare(`SELECT 1 FROM board_entries WHERE ${guard} AND status=? AND signature=?
      AND EXISTS(SELECT 1 FROM board_entries WHERE id=? AND author=?)`).bind(...args,next.status,revision,key,v.id).first(),
      'Запись или права изменились. Откройте журнал заново.',409);
  }
  return {id,revision};
}
