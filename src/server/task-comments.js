import {inScope} from '../shared.js';
import {check,list,str} from './common.js';
import {uuid} from './media.js';

export async function taskComments(db,viewer,input,write=false){
  const task=await db.prepare('SELECT * FROM tasks WHERE id=? AND workspace=?')
    .bind(str(input.id,120),viewer.active_format).first();
  check(task&&inScope(task,viewer),'Задача недоступна.',404);
  if(write){
    const token=uuid(input.token),body=str(input.body,2000);
    const written=await db.prepare(`INSERT INTO task_comments(token,task_id,author,body,created_at)
      SELECT ?,id,?,?,? FROM tasks WHERE id=? AND version=? AND workspace=?
      ON CONFLICT(token) DO NOTHING`)
      .bind(token,viewer.id,body,Date.now(),task.id,task.version,viewer.active_format).run();
    const saved=await db.prepare(`SELECT c.seq FROM task_comments c JOIN tasks t ON t.id=c.task_id
      WHERE c.token=? AND c.task_id=? AND c.author=? AND c.body=? AND t.version=?`)
      .bind(token,task.id,viewer.id,body,task.version).first();
    check(saved,'Задача или комментарий изменились. Откройте задачу снова.',409);
    return {seq:saved.seq,deliver:written.meta.changes>0};
  }
  const before=Number(input.before??Number.MAX_SAFE_INTEGER);
  check(Number.isSafeInteger(before)&&before>0,'Неверная страница.');
  const rows=await list(db.prepare(`SELECT c.seq,c.body,c.created_at,m.name FROM task_comments c
    JOIN tasks t ON t.id=c.task_id JOIN members m ON m.id=c.author
    WHERE c.task_id=? AND t.version=? AND c.seq<? ORDER BY c.seq DESC LIMIT 31`).bind(task.id,task.version,before));
  return {items:rows.slice(0,30).reverse(),before:rows.length>30?rows[29].seq:null};
}
