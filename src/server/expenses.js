import {expenseChoice,rememberExpenseChoice} from './expense-choice.js';
import {cafeDay,validDay} from '../shared.js';
import {expenseCategories,maxExpenseKopecks,parseExpenseMessage,suggestExpenseCategory} from '../expense-categories.js';
import {check,list,pick,str} from './common.js';
import {uuid} from './media.js';

const approved = "m.home_format IS NOT NULL AND m.role NOT IN ('assistant','removed') AND (m.role<>'member' OR m.role_confirmed=1) AND r.approval_status='approved'";
const approvedPeople = ' FROM members m JOIN staff_registration r ON r.member_id=m.id ';
const activeMember = 'EXISTS(SELECT 1'+approvedPeople+' WHERE m.id=? AND '+approved+')';
const memberStatuses = "('pending','accepted')";
const limit = 50;
const revisionSql = alias=>`COALESCE((SELECT MAX(CAST(substr(s.id,18,16) AS INTEGER)) FROM settings s
  WHERE substr(s.id,-37)='/'||${alias}.id),0)`;
const revisionMarker = (id,revision)=>'expense-revision/'+revision+'/'+id;
const entryMarkerCleanup = (db,id,keep=null)=>db.prepare(`DELETE FROM settings WHERE substr(id,-37)='/'||?
  AND id LIKE 'expense-revision/%' AND (? IS NULL OR id<>?) AND (? IS NULL OR EXISTS(SELECT 1 FROM settings WHERE id=?))`)
  .bind(id,keep,keep,keep,keep);

export function canUseExpenses(viewer) {
  return Boolean(viewer.staff_access && viewer.role !== 'assistant' && viewer.role !== 'removed');
}

function checkStaff(v) {
  check(canUseExpenses(v),'Расходы доступны одобренным участникам.',403);
}

function walletId(scope,owner) { return scope + ':' + owner; }

function walletAccess(v,id) {
  const match = /^(personal|shared):(.{1,240})$/u.exec(typeof id === 'string' ? id : '');
  check(match,'Счёт не найден.',404);
  const [,scope,owner] = match;
  if (owner === v.id) return {scope,owner,manager:true,predicate:activeMember,args:[v.id]};
  check(scope === 'shared','Счёт не найден.',404);
  const predicate = `${activeMember} AND ${activeMember} AND EXISTS(
    SELECT 1 FROM expense_memberships WHERE owner_id=? AND member_id=? AND status='accepted')`;
  return {scope,owner,manager:false,predicate,args:[v.id,owner,owner,v.id]};
}

export async function expenseIndex(db,v) {
  checkStaff(v);
  const records = await list(db.prepare(`SELECT s.id,s.owner_id,m.name owner_name,s.status ${approvedPeople}
    JOIN expense_memberships s ON s.owner_id=m.id WHERE s.member_id=? AND s.status IN ${memberStatuses} AND ${approved}
    ORDER BY m.name,s.owner_id`).bind(v.id));
  const wallets = ['personal','shared'].map(scope=>({
    id:walletId(scope,v.id),scope,owner_id:v.id,owner_name:v.name,can_manage:true
  }));
  const ownActivity=await db.prepare(`SELECT EXISTS(SELECT 1 FROM expense_entries WHERE owner_id=? AND scope='shared') OR EXISTS(SELECT 1 FROM expense_memberships WHERE owner_id=? AND status IN ${memberStatuses}) used`).bind(v.id,v.id).first();
  wallets[1].has_activity=Boolean(ownActivity.used);
  const invitations = [];
  for (const row of records) {
    if (row.status === 'pending') invitations.push({id:row.id,owner_name:row.owner_name,wallet_id:walletId('shared',row.owner_id)});
    else wallets.push({id:walletId('shared',row.owner_id),scope:'shared',owner_id:row.owner_id,owner_name:row.owner_name,can_manage:false});
  }
  return {wallets,invitations};
}

export async function expensePeople(db,v,query) {
  checkStaff(v);
  const name = str(query,80);
  check(name.length >= 2,'Введите хотя бы две буквы.');
  const lower = name.toLowerCase();
  const title = lower.replace(/(^|[\s-])(\p{L})/gu,(_,space,letter)=>space+letter.toUpperCase());
  const items = await list(db.prepare(`SELECT m.id,m.name ${approvedPeople}
    WHERE ${approved} AND m.id<>? AND NOT EXISTS(SELECT 1 FROM expense_memberships s
    WHERE s.owner_id=? AND s.member_id=m.id AND s.status IN ${memberStatuses}) AND
    (instr(m.name,?) OR instr(m.name,?) OR instr(m.name,?) OR lower(r.email)=?)
    ORDER BY m.name,m.id LIMIT 25`).bind(v.id,v.id,lower,title,name.toUpperCase(),lower));
  return {items};
}

function monthBounds(month) {
  check(typeof month==='string' && validDay(month+'-01'),'Выберите месяц.');
  const next = new Date(month+'-01T12:00:00Z');
  next.setUTCMonth(next.getUTCMonth()+1);
  return [month+'-01',next.toISOString().slice(0,10)];
}

function previousMonth(month) {
  const date = new Date(month+'-01T12:00:00Z');
  date.setUTCMonth(date.getUTCMonth()-1);
  return date.toISOString().slice(0,7);
}

function totals(rows) {
  const total_kopecks = rows.reduce((sum,row)=>sum+row.amount_kopecks,0);
  check(Number.isSafeInteger(total_kopecks),'Сумма превышает допустимый диапазон.',422);
  return {total_kopecks,categories:rows};
}

export async function expenseLedger(db,v,params,now=Date.now()) {
  checkStaff(v);
  const current = cafeDay(now).slice(0,7), month = params.get('month') ?? current;
  const bounds = monthBounds(month);
  const before = Number(params.get('before') ?? Number.MAX_SAFE_INTEGER);
  check(Number.isSafeInteger(before) && before>0,'Проверьте страницу.');
  const wallet = walletAccess(v,params.get('wallet'));
  const closedMonth = month < current ? month : previousMonth(current);
  // An ACL change and all ledger reads are ordered by the same DB snapshot.
  const queries = [
    db.prepare('SELECT ('+wallet.predicate+') allowed').bind(...wallet.args),
    db.prepare(`SELECT e.seq,e.id,e.day,e.description,e.amount_kopecks,e.category,e.author,${revisionSql('e')} revision,
      COALESCE(m.name,'Удалённый участник') author_name FROM expense_entries e LEFT JOIN members m ON m.id=e.author
      WHERE e.owner_id=? AND e.scope=? AND e.day>=? AND e.day<? AND e.seq<? AND ${wallet.predicate}
      ORDER BY e.seq DESC LIMIT ?`).bind(wallet.owner,wallet.scope,...bounds,before,...wallet.args,limit+1)
  ];
  // The transactional snapshot serves only authorized results. Gate aggregate scans in SQL as well.
  const aggregate = (days) => db.prepare(`SELECT category,SUM(amount_kopecks) amount_kopecks FROM expense_entries
    WHERE owner_id=? AND scope=? AND day>=? AND day<? AND ${wallet.predicate}
    GROUP BY category ORDER BY amount_kopecks DESC,category`).bind(wallet.owner,wallet.scope,...days,...wallet.args);
  queries.push(aggregate(bounds));
  const withMembers = wallet.manager && wallet.scope==='shared';
  if (withMembers) queries.push(db.prepare(`SELECT s.id,s.member_id,m.name,s.status FROM expense_memberships s
    JOIN members m ON m.id=s.member_id WHERE s.owner_id=? AND s.status IN ${memberStatuses}
    ORDER BY m.name,s.member_id`).bind(wallet.owner));
  const close = !params.has('before');
  if (close && closedMonth!==month) queries.push(aggregate(monthBounds(closedMonth)));
  const historyBefore=params.get('history_before')??current;
  monthBounds(historyBefore);
  queries.push(db.prepare(`SELECT substr(day,1,7) month,category,SUM(amount_kopecks) amount_kopecks FROM expense_entries
    WHERE owner_id=? AND scope=? AND day<? AND day<? AND ${wallet.predicate}
      AND substr(day,1,7) IN (SELECT DISTINCT substr(day,1,7) FROM expense_entries WHERE owner_id=? AND scope=? AND day<? AND day<? ORDER BY 1 DESC LIMIT 13)
    GROUP BY substr(day,1,7),category ORDER BY month DESC,amount_kopecks DESC,category`)
    .bind(wallet.owner,wallet.scope,current+'-01',historyBefore+'-01',...wallet.args,wallet.owner,wallet.scope,current+'-01',historyBefore+'-01'));
  const result = await db.batch(queries);
  check(result[0].results[0].allowed,'Счёт не найден.',404);
  const page = result[1].results, items = page.slice(0,limit);
  const summary = totals(result[2].results);
  const history=new Map();
  for(const row of result.at(-1).results){if(!history.has(row.month))history.set(row.month,[]);history.get(row.month).push({category:row.category,amount_kopecks:row.amount_kopecks});}
  const months=[...history.keys()],closed_months=months.slice(0,12).map(month=>({month,...totals(history.get(month))}));
  return {items,...summary,closed_months,next_history_before:months.length>12?months[11]:null,members:withMembers?result[3].results:[],next_before:page.length>limit?items.at(-1).seq:null,
    ...(close ? {closed_month:{month:closedMonth,...(closedMonth===month?summary:totals(result[withMembers?4:3].results))}} : {})};
}

async function addExpense(db,v,b) {
  const wallet = walletAccess(v,b.wallet), id = uuid(b.id);
  const fields = b.text===undefined ? b : parseExpenseMessage(b.text);
  check(fields,'Укажите одну сумму в рублях и описание. Например, «Аптека 850 ₽».');
  if (b.text!==undefined) check(b.description===undefined && b.amount_kopecks===undefined,'Передайте либо строку расхода, либо заполненную форму.');
  const description = str(fields.description,240), amount = fields.amount_kopecks;
  check(Number.isSafeInteger(amount) && amount>0 && amount<=maxExpenseKopecks,'Введите положительную сумму с точностью до копейки.');
  const automatic = b.category===undefined || b.category==='auto';
  const category = automatic ? (await expenseChoice(db,v,b.wallet,description)).category : pick(b.category,expenseCategories);
  const day = b.day ?? cafeDay();
  check(validDay(day),'Проверьте дату расхода.');
  const [access,inserted,saved] = await db.batch([
    db.prepare('SELECT ('+wallet.predicate+') allowed').bind(...wallet.args),
    db.prepare(`INSERT INTO expense_entries(id,owner_id,scope,author,amount_kopecks,description,category,day)
      SELECT ?,?,?,?,?,?,?,? WHERE ${wallet.predicate} ON CONFLICT(id) DO NOTHING`)
      .bind(id,wallet.owner,wallet.scope,v.id,amount,description,category,day,...wallet.args),
    db.prepare(`SELECT day,amount_kopecks,description,category FROM expense_entries WHERE id=? AND author=? AND owner_id=? AND scope=?`)
      .bind(id,v.id,wallet.owner,wallet.scope)
  ]);
  check(access.results[0].allowed,'Счёт не найден.',404);
  const row=saved.results[0];
  check(row && row.day===day && row.amount_kopecks===amount && row.description===description && (automatic || row.category===category),
    'Этот расход уже записан с другими данными. Обновите список.',409);
  if(inserted.meta.changes&&(b.learn_choice===true||b.forget_choice===true))await rememberExpenseChoice(db,v,b.wallet,description,b.forget_choice?'auto':category,id,wallet.predicate,wallet.args);
}

async function editableEntry(db,v,b) {
  const wallet=walletAccess(v,b.wallet),id=uuid(b.id);
  const row=await db.prepare(`SELECT e.*,${revisionSql('e')} revision FROM expense_entries e
    WHERE e.id=? AND e.owner_id=? AND e.scope=? AND ${wallet.predicate}`).bind(id,wallet.owner,wallet.scope,...wallet.args).first();
  check(row,'Расход не найден.',404);
  check(row.author===v.id,'Изменять и удалять расход может только его автор.',403);
  check(Number.isSafeInteger(b.revision)&&b.revision>=0&&b.revision===row.revision,'Расход уже изменился. Обновите список.',409);
  return {wallet,id,row};
}

async function editExpense(db,v,b) {
  const {wallet,id,row}=await editableEntry(db,v,b);
  const fields=b.text===undefined?b:parseExpenseMessage(b.text);
  check(fields,'Укажите одну сумму в рублях и описание. Например, «Аптека 850 ₽».');
  if(b.text!==undefined)check(b.description===undefined&&b.amount_kopecks===undefined,'Передайте либо строку расхода, либо заполненную форму.');
  const description=str(fields.description,240),amount=fields.amount_kopecks;
  check(Number.isSafeInteger(amount)&&amount>0&&amount<=maxExpenseKopecks,'Введите положительную сумму с точностью до копейки.');
  const automatic=b.category===undefined||b.category==='auto';
  const category=automatic?(await expenseChoice(db,v,b.wallet,description)).category:pick(b.category,expenseCategories);
  const day=b.day??row.day;check(validDay(day),'Проверьте дату расхода.');
  const revision=Math.max(Date.now(),row.revision+1),marker=revisionMarker(id,revision);
  const statements=[
    db.prepare(`UPDATE expense_entries SET amount_kopecks=?,description=?,category=?,day=?
      WHERE id=? AND author=? AND owner_id=? AND scope=? AND ${wallet.predicate} AND ${revisionSql('expense_entries')}=?`)
      .bind(amount,description,category,day,id,v.id,wallet.owner,wallet.scope,...wallet.args,row.revision),
    db.prepare('INSERT INTO settings(id) SELECT ? WHERE changes()=1').bind(marker),
    entryMarkerCleanup(db,id,marker)
  ];
  const [updated]=await db.batch(statements);
  check(updated.meta.changes===1,'Расход уже изменился. Обновите список.',409);
  if(b.learn_choice===true||b.forget_choice===true)await rememberExpenseChoice(db,v,b.wallet,description,b.forget_choice?'auto':category,id+'-'+revision,wallet.predicate,wallet.args);
}

async function deleteExpense(db,v,b) {
  const {wallet,id,row}=await editableEntry(db,v,b);
  const [removed]=await db.batch([
    db.prepare(`DELETE FROM expense_entries WHERE id=? AND author=? AND owner_id=? AND scope=?
      AND ${wallet.predicate} AND ${revisionSql('expense_entries')}=?`)
      .bind(id,v.id,wallet.owner,wallet.scope,...wallet.args,row.revision),
    db.prepare(`DELETE FROM settings WHERE substr(id,-37)='/'||? AND id LIKE 'expense-revision/%'
      AND NOT EXISTS(SELECT 1 FROM expense_entries WHERE id=?)`).bind(id,id)
  ]);
  check(removed.meta.changes===1,'Расход уже изменился. Обновите список.',409);
}

async function invite(db,v,b) {
  const member = str(b.member_id,240), id = uuid(b.id);
  check(member!==v.id,'Вы уже владелец этого счёта.');
  const [eligible,,saved] = await db.batch([
    db.prepare('SELECT ('+activeMember+') ok').bind(member),
    db.prepare(`INSERT OR IGNORE INTO expense_memberships(id,owner_id,member_id,status)
      SELECT ?,?,?,'pending' WHERE ${activeMember} AND ${activeMember}`).bind(id,v.id,member,v.id,member),
    db.prepare('SELECT status FROM expense_memberships WHERE owner_id=? AND member_id=? AND id=?').bind(v.id,member,id)
  ]);
  check(eligible.results[0].ok,'Сотрудник недоступен.',404);
  check(['pending','accepted'].includes(saved.results[0]?.status),'Приглашение или доступ уже изменились. Обновите список.',409);
}

async function decide(db,v,b) {
  const id = uuid(b.id), revoke = b.action==='revoke';
  const status = {accept:'accepted',decline:'declined',revoke:'revoked'}[b.action];
  const filter = revoke ? 'owner_id=?' :
    'member_id=? AND EXISTS(SELECT 1'+approvedPeople+' WHERE m.id=expense_memberships.owner_id AND '+approved+')';
  const [,saved] = await db.batch([
    db.prepare(`UPDATE expense_memberships SET status=? WHERE id=? AND ${filter} AND ${activeMember}
      AND status IN ${revoke?memberStatuses:"('pending')"}`).bind(status,id,v.id,v.id),
    db.prepare('SELECT status FROM expense_memberships WHERE id=? AND '+filter).bind(id,v.id)
  ]);
  check(saved.results.length,'Приглашение не найдено.',404);
  check(saved.results[0].status===status,'Приглашение уже изменено. Обновите список.',409);
}

export async function writeExpense(db,v,b) {
  checkStaff(v);
  if (b.action==='add') await addExpense(db,v,b);
  else if (b.action==='edit') await editExpense(db,v,b);
  else if (b.action==='delete') await deleteExpense(db,v,b);
  else if (b.action==='invite') await invite(db,v,b);
  else if (['accept','decline','revoke'].includes(b.action)) await decide(db,v,b);
  else check(false,'Неизвестное действие.');
  return {ok:true};
}

export async function expenseSuggestion(db,v,params){checkStaff(v);const wallet=walletAccess(v,params.wallet);check(await db.prepare('SELECT ('+wallet.predicate+') ok').bind(...wallet.args).first('ok'),'Счёт не найден.',404);return expenseChoice(db,v,params.wallet,str(params.description,240));}
