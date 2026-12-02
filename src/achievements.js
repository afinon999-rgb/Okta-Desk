import {meritNames,pokerProgress,supervises,workProgress} from './achievement-rules.js';
import {cafeDay} from './shared.js';
import {canDo,isLeader} from './roles.js';
import {check,changes,pick,str} from './server/common.js';
import {brewMember} from './server/conversations.js';
import {findRole} from './server/role-profiles.js';

const levels=[[1,'Первый месяц'],[6,'Полгода вместе'],[12,'Год в команде'],[36,'Три года в команде'],[60,'Пять лет в команде']];

function anniversary(start,months){
  const [year,month,day]=start.split('-').map(Number);
  const first=new Date(Date.UTC(year,month-1+months,1));
  const lastDay=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  first.setUTCDate(Math.min(day,lastDay));
  return first.toISOString().slice(0,10);
}
function validStart(day,today){
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<'1000-01-01'||day>today)return false;
  const parsed=new Date(day+'T12:00:00Z');
  return Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===day;
}
async function recipient(db,viewer,id){
  check(viewer.active_format==='brew'&&viewer.role!=='assistant','Достижения доступны сотрудникам Окта-Брю.',403);
  if(id===viewer.id)return {...viewer,is_lead:isLeader(viewer)};
  check(isLeader(viewer),'Просмотр достижений коллег доступен руководителю.',403);
  const person=await db.prepare(`SELECT p.id,p.name,p.role,p.home_format,p.dual_access,
    EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id) is_owner FROM members p WHERE p.id=? AND ${brewMember}`).bind(id).first();
  check(person,'Сотрудник недоступен.',404);
  const profile=await findRole(db,person.role);
  person.profile=profile;person.role_area=profile?.area;person.is_lead=Boolean(person.is_owner||profile?.lead);
  check(supervises(viewer,person),'Сотрудник недоступен.',403);
  return person;
}
export async function achievementPage(db,viewer,memberId){
  const person=await recipient(db,viewer,memberId==null?viewer.id:str(memberId,200));
  const today=cafeDay();
  const [employment,awards,tasks,publications,game]=await db.batch([
    db.prepare('SELECT start_day FROM employment_starts WHERE member_id=?').bind(person.id),
    db.prepare(`SELECT m.badge,m.reason,m.awarded_at,p.name AS awarded_by_name
      FROM staff_merits m JOIN members p ON p.id=m.awarded_by
      WHERE m.member_id=? ORDER BY m.awarded_at DESC,m.badge`).bind(person.id),
    db.prepare(`SELECT COUNT(*) AS total FROM completions c JOIN tasks t ON t.id=c.task_id
      WHERE c.member_id=? AND t.workspace='brew' AND t.sample=0`).bind(person.id),
    db.prepare(`SELECT e.kind,COUNT(*) AS total FROM board_entries e
      WHERE e.author=? AND e.workspace='brew' AND e.status='ready' AND e.kind IN ('invoices','training')
      AND ((e.kind='training' AND trim(e.body)<>'') OR EXISTS(
        SELECT 1 FROM board_uploads u WHERE u.entry_id=e.id AND u.object_key IS NOT NULL))
      GROUP BY e.kind`).bind(person.id),
    db.prepare(`WITH running AS (
        SELECT day,wins,net_chips,SUM(net_chips) OVER (ORDER BY day) AS total
        FROM poker_achievement_days WHERE member_id=? AND day<=?
      ), previous AS (
        SELECT *,MAX(total) OVER (ORDER BY day ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS record
        FROM running
      )
      SELECT COALESCE(SUM(wins),0) AS wins,COALESCE(SUM(net_chips),0) AS net,
        COUNT(CASE WHEN day<? AND total>MAX(0,COALESCE(record,0)) THEN 1 END) AS growth
      FROM previous`).bind(person.id,today,today)
  ]);
  const counts=Object.fromEntries(publications.results.map(row=>[row.kind,row.total]));
  const work=[workProgress('tasks',tasks.results[0].total)];
  if(counts.invoices||canDo(person,'invoices.upload'))work.push(workProgress('invoices',counts.invoices||0));
  if(counts.training||['kitchen','bar'].some(area=>canDo(person,'training.publish',area)))work.push(workProgress('training',counts.training||0));
  const start=employment.results[0]?.start_day||null;
  const {wins,net,growth}=game.results[0];
  const milestones=start?levels.map(([months,title])=>({months,title,day:anniversary(start,months)})):[];
  const manage=supervises(viewer,person);
  return {id:person.id,name:person.name,today,start,can_set_start:manage,can_award:manage&&viewer.id!==person.id,
    awards:awards.results,work,poker:{net,tracks:[pokerProgress('wins',wins),pokerProgress('growth',growth)]},tenure:milestones.filter(item=>item.day<=today),next:milestones.find(item=>item.day>today)||null};
}
export async function changeAchievement(db,viewer,action,body){
  check(isLeader(viewer),'Достижения назначает руководитель.',403);
  const id=str(body.member,200),person=await recipient(db,viewer,id);
  check(supervises(viewer,person),'Сотрудник недоступен.',403);
  if(action==='achievements/start'){
    const day=body.day,previous=body.previous;
    check(validStart(day,cafeDay()),'Укажите действительную дату начала работы до сегодняшнего дня включительно.');
    check(previous===null||validStart(previous,cafeDay()),'Обновите карточку сотрудника.');
    const now=Date.now();
    const write=previous===null?
      db.prepare('INSERT INTO employment_starts(member_id,start_day,updated_by,updated_at) VALUES(?,?,?,?) ON CONFLICT(member_id) DO NOTHING').bind(id,day,viewer.id,now):
      db.prepare('UPDATE employment_starts SET start_day=?,updated_by=?,updated_at=? WHERE member_id=? AND start_day=?').bind(day,viewer.id,now,id,previous);
    if(!changes(await write.run())){
      const existing=await db.prepare('SELECT start_day FROM employment_starts WHERE member_id=?').bind(id).first('start_day');
      check(existing===day,'Дата уже изменена. Откройте карточку заново.',409);
    }
    return {};
  }
  check(action==='achievements/award','Раздел не найден.',404);
  check(id!==viewer.id,'Выберите коллегу для награждения.',403);
  const badge=pick(body.badge,meritNames),reason=str(body.reason,400);
  const write=await db.prepare(`INSERT INTO staff_merits(member_id,badge,reason,awarded_by,awarded_at)
    VALUES(?,?,?,?,?) ON CONFLICT(member_id,badge) DO NOTHING`).bind(id,badge,reason,viewer.id,Date.now()).run();
  if(!changes(write)){
    const existing=await db.prepare('SELECT reason,awarded_by FROM staff_merits WHERE member_id=? AND badge=?').bind(id,badge).first();
    check(existing?.awarded_by===viewer.id&&existing.reason===reason,'Эта награда уже есть у сотрудника.',409);
  }
  return {};
}
