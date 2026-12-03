import { check,list,sha256,str } from './common.js';
import { uuid } from './media.js';

const latest="(SELECT side FROM owner_letter_messages WHERE letter_id=l.id ORDER BY seq DESC LIMIT 1) AS last_side,(SELECT MAX(seq) FROM owner_letter_messages WHERE letter_id=l.id) AS last_seq,(SELECT MAX(created_at) FROM owner_letter_messages WHERE letter_id=l.id) AS updated_at";
const unread="EXISTS(SELECT 1 FROM owner_letter_messages incoming WHERE incoming.letter_id=l.id AND incoming.side='employee' AND incoming.seq>l.owner_read_seq)";
export const countUnreadLetters=db=>db.prepare('SELECT COUNT(*) AS unread FROM owner_letters l WHERE '+unread);
const summary="SELECT l.id,l.subject,l.created_at,"+latest+" FROM owner_letters l";
const employeeSummary="SELECT l.id,l.subject,l.created_at,"+latest+",COALESCE((SELECT MAX(seq) FROM owner_letter_messages WHERE letter_id=l.id AND side='owner'),0) AS last_owner_seq FROM owner_letters l";
function accessKey(value){
  check(typeof value==='string'&&/^[a-f0-9]{64}$/.test(value),'Проверьте код переписки.',404);return value;
}
async function readLetter(db,b,v){
  const id=uuid(b.id);
  if(b.inbox===true){check(v.is_owner,'Входящие владельца доступны только владельцу.',403);}
  const filter=b.inbox===true?'':' AND l.digest=?',args=[id];
  if(filter)args.push(await sha256(accessKey(b.key)));
  const letter=await db.prepare(summary+' WHERE l.id=?'+filter).bind(...args).first();
  check(letter,'Переписка не найдена. Проверьте код.',404);
  return letter;
}
export async function ownerInbox(db,v,before){
  check(v.is_owner,'Входящие владельца доступны только владельцу.',403);
  const cursor=Number(before||Number.MAX_SAFE_INTEGER);
  check(Number.isSafeInteger(cursor)&&cursor>0,'Неизвестная страница.');
  const rows=await list(db.prepare('SELECT * FROM (SELECT l.id,l.subject,l.created_at,'+latest+','+unread+' AS unread FROM owner_letters l) WHERE last_seq<? ORDER BY last_seq DESC LIMIT 41').bind(cursor));
  return {items:rows.slice(0,40),cursor:rows.length>40?rows[39].last_seq:null};
}
export async function letters(action,b,db,v){
  if(action==='create'){
    const id=uuid(b.id),digest=await sha256(accessKey(b.key)),subject=str(b.subject,110),body=str(b.body,6000),token=uuid(b.token),now=Date.now();
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO owner_letters(id,digest,subject,created_at) VALUES(?,?,?,?)').bind(id,digest,subject,now),
      db.prepare("INSERT OR IGNORE INTO owner_letter_messages(token,letter_id,side,body,created_at) SELECT ?,id,'employee',?,? FROM owner_letters WHERE id=? AND digest=? AND NOT EXISTS(SELECT 1 FROM owner_letter_messages WHERE letter_id=?)").bind(token,body,now,id,digest,id)
    ]);
    check(await db.prepare("SELECT l.id FROM owner_letters l JOIN owner_letter_messages m ON m.letter_id=l.id WHERE l.id=? AND l.digest=? AND l.subject=? AND m.token=? AND m.body=?").bind(id,digest,subject,token,body).first(),'Не удалось сохранить письмо с этим кодом.',409);
    return {id};
  }
  if(action==='mine'){
    check(Array.isArray(b.keys)&&b.keys.length<=40,'Слишком много переписок.');
    if(!b.keys.length)return {items:[]};
    const args=await Promise.all(b.keys.map(async k=>[uuid(k.id),await sha256(accessKey(k.key))]));
    return {items:await list(db.prepare(employeeSummary+' WHERE (l.id,l.digest) IN ('+args.map(()=>'(?,?)').join(',')+') ORDER BY last_seq DESC').bind(...args.flat()))};
  }
  const letter=await readLetter(db,b,v);
  if(action==='read'){
    const before=Number(b.before||Number.MAX_SAFE_INTEGER);check(Number.isSafeInteger(before)&&before>0,'Неизвестная страница.');
    const rows=await list(db.prepare('SELECT seq,side,body,created_at FROM owner_letter_messages WHERE letter_id=? AND seq<? ORDER BY seq DESC LIMIT 61').bind(letter.id,before));
    if(b.inbox===true&&!b.before&&rows.length){
      await db.prepare('UPDATE owner_letters SET owner_read_seq=MAX(owner_read_seq,?) WHERE id=?').bind(rows[0].seq,letter.id).run();
    }
    return {letter,messages:rows.slice(0,60).reverse(),more:rows.length>60};
  }
  check(action==='reply','Раздел не найден.',404);
  const side=b.inbox===true?'owner':'employee',token=uuid(b.token),body=str(b.body,6000);
  await db.prepare('INSERT OR IGNORE INTO owner_letter_messages(token,letter_id,side,body,created_at) VALUES(?,?,?,?,?)').bind(token,letter.id,side,body,Date.now()).run();
  check(await db.prepare('SELECT seq FROM owner_letter_messages WHERE token=? AND letter_id=? AND side=? AND body=?').bind(token,letter.id,side,body).first(),'Сообщение уже изменилось.',409);
  return {id:letter.id};
}
