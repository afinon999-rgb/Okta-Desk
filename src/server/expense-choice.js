import {sha256} from './common.js';
import {expenseCategories,suggestExpenseCategory} from '../expense-categories.js';
export const normalizeExpenseChoice=text=>String(text).normalize('NFKC').toLocaleLowerCase('ru').replaceAll('ё','е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const prefix=async(v,wallet,text)=>'expense-choice/'+await sha256(JSON.stringify([v.id,wallet,normalizeExpenseChoice(text)]))+'/';
export async function expenseChoice(db,v,wallet,text){
  const key=await prefix(v,wallet,text),row=await db.prepare("SELECT id FROM settings WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1").bind(key,key+'~').first();
  const category=row?.id.split('/').at(-1);
  return {category:category&&Object.hasOwn(expenseCategories,category)?category:suggestExpenseCategory(text),learned:Boolean(category&&category!=='auto')};
}
export async function rememberExpenseChoice(db,v,wallet,text,category,event,guard,args){
  const key=await prefix(v,wallet,text),end=key+'~';
  // Allocate the order inside the write transaction, including corrections saved in one millisecond.
  const latest="SELECT id FROM settings WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1";
  await db.batch([
    db.prepare(`INSERT INTO settings(id) SELECT ?||printf('%016d',max(?,COALESCE((SELECT CAST(substr(id,?,16) AS INTEGER)+1 FROM settings WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1),0)))||? WHERE ${guard}`)
      .bind(key,Date.now(),key.length+1,key,end,'/'+event+'/'+category,...args),
    db.prepare(`DELETE FROM settings WHERE id>=? AND id<? AND id<>(${latest}) AND changes()=1`).bind(key,end,key,end)
  ]);
}
