import {canDo,defaultRoles,isLeader,roleProfile} from '../roles.js';
import {requireScheduleReader} from './schedule-projection.js';
import {shifts,validDay} from '../shared.js';
import {isKitchenDuration,scheduleSlots,shiftCapacity,weekDates} from '../schedule-rules.js';
import {brewMember} from './conversations.js';
import {check,list,str} from './common.js';
import {requireVenue} from './team-data.js';

const departments=['kitchen','bar'];
const defaults=JSON.stringify(Object.fromEntries(Object.entries(defaultRoles).map(([id,{title,area}])=>[id,{title,area}])));
const eligible=`SELECT p.id,p.name,
    COALESCE(r.title,json_extract(d.value,'$.title'),'Сотрудник') AS role_label,
    COALESCE(r.area,json_extract(d.value,'$.area'),'all') AS role_area
  FROM members p
  LEFT JOIN role_profiles r ON r.id=p.role LEFT JOIN json_each(?) d ON d.key=p.role
  WHERE ${brewMember}`;
const scope='branch=? AND day=? AND shift=? AND area=?';
const qualified=area=>area==='kitchen'?['kitchen','service','all']:['bar','all'];
function canEdit(viewer){
  return isLeader(viewer)&&canDo(viewer,'schedule.manage');
}
async function validate(db,viewer,branch,day){
  check(viewer.active_format==='brew'&&viewer.role!=='assistant','График доступен сотрудникам Окта-Брю.',403);
  check(validDay(day),'Выберите дату в календаре.');
  const status=await db.prepare('SELECT approval_status FROM staff_registration WHERE member_id=?').bind(viewer.id).first('approval_status');
  check(status==='approved','Для доступа требуется подтверждение регистрации.',403);
  await requireVenue(db,viewer.active_format,branch);
}
const shiftMembers=`SELECT a.day,a.shift,a.area,p.id,p.name FROM schedule_assignments a JOIN members p ON p.id=a.member_id
  LEFT JOIN staff_registration sr ON sr.member_id=p.id
  WHERE (sr.approval_status='approved' OR p.role='removed') AND a.branch=?`;
const orderByName=' ORDER BY p.name COLLATE NOCASE,p.id';

export async function readSchedule(db,viewer,{branch,day,view,shift,area,model}){
  const permitted=requireScheduleReader(viewer);
  await validate(db,viewer,branch,day);
  const durationModel=model==='duration';
  check(!permitted||!area||area===permitted,'Нет доступа к графику этого направления.',403);
  const visible=permitted?[permitted]:departments;
  const managed=canEdit(viewer)?visible:[];
  const editable=managed.filter(area=>area!=='kitchen'||durationModel);
  if(view==='week'){
    const dates=weekDates(day);
    const days=new Map(dates.map(date=>[date,{day:date,first:{kitchen:[],bar:[]},second:{kitchen:[],bar:[]},
      ...(durationModel?{full:{kitchen:[]},half:{kitchen:[]}}:{})}]));
    const [assignments,homeStaff]=await db.batch([
      db.prepare(shiftMembers+' AND a.day BETWEEN ? AND ? AND (? IS NULL OR a.area=?)'+orderByName).bind(branch,dates[0],dates.at(-1),permitted,permitted),
      db.prepare(eligible+` AND EXISTS(SELECT 1 FROM staff_registration sr WHERE sr.member_id=p.id AND (sr.workplace=? OR EXISTS(SELECT 1 FROM json_each(sr.extra_workplaces) x WHERE json_extract(x.value,'$.id')=?)))`
        +orderByName).bind(defaults,branch,branch)
    ]);
    for(const {day:date,shift,area,id,name} of assignments.results)days.get(date)[shift]?.[area]?.push({id,name});
    const staff={kitchen:[],bar:[]};
    for(const person of homeStaff.results){
      for(const area of visible){
        if(qualified(area).includes(person.role_area))staff[area].push({id:person.id,name:person.name});
      }
    }
    return {branch,editable,staff,days:[...days.values()]};
  }
  if(view==='roster'){
    const slots=durationModel?scheduleSlots(area):shifts;
    check(slots.some(item=>item.id===shift)&&departments.includes(area),'Выберите смену и направление.');
    check(canEdit(viewer),'Ваша роль не может изменять это направление.',403);
    const people=await list(db.prepare(shiftMembers+' AND a.day=? AND a.shift=? AND a.area=?'+orderByName).bind(branch,day,shift,area));
    return {members:people.map(({id,name})=>({id,name}))};
  }
  const [cells,assignments,people]=await db.batch([
    db.prepare('SELECT shift,area,version FROM schedule_shifts WHERE branch=? AND day=? AND (? IS NULL OR area=?)').bind(branch,day,permitted,permitted),
    db.prepare(shiftMembers+' AND a.day=? AND (? IS NULL OR a.area=?)'+orderByName).bind(branch,day,permitted,permitted),
    ...(managed.length?[db.prepare(`SELECT e.*,a.shift AS busy_shift,a.branch AS busy_branch,a.area AS busy_area
      FROM (${eligible}) e LEFT JOIN schedule_assignments a ON a.member_id=e.id AND a.day=?
      ORDER BY e.name COLLATE NOCASE,e.id`).bind(defaults,day)]:[])
  ]);
  const candidates=new Map();
  for(const row of people?.results||[]){
    if(!managed.some(area=>qualified(area).includes(row.role_area)))continue;
    const person=candidates.get(row.id)||{id:row.id,name:row.name,area:row.role_area,role:row.role_label,busy:[]};
    if(row.busy_shift)person.busy.push({shift:row.busy_shift,branch:row.busy_branch,area:row.busy_area});
    candidates.set(row.id,person);
  }
  const versionOf=(shift,area)=>cells.results.find(c=>c.shift===shift&&c.area===area)?.version||0;
  const entry=(shift,area)=>({
    shift,area,version:versionOf(shift,area),
    members:assignments.results.filter(a=>a.shift===shift&&a.area===area).map(({id,name})=>({id,name}))
  });
  if(!durationModel)return {branch,day,editable,candidates:[...candidates.values()],
    shifts:shifts.flatMap(({id})=>visible.map(area=>entry(id,area)))};
  const current=visible.flatMap(area=>scheduleSlots(area).map(({id})=>entry(id,area)));
  const legacy=visible.includes('kitchen')?shifts.map(({id})=>({...entry(id,'kitchen'),legacy:true})).filter(e=>e.members.length):[];
  const legacyVersions=Object.fromEntries(visible.includes('kitchen')?shifts.map(({id})=>[id,versionOf(id,'kitchen')]):[]);
  return {branch,day,editable,candidates:[...candidates.values()],shifts:[...current,...legacy],legacyVersions};
}
function transferVersions(body){
  const sources={};
  const valid=v=>Number.isSafeInteger(v)&&v>=0;
  if(body.legacyVersions!==undefined){
    const versions=body.legacyVersions;
    check(versions&&Object.keys(versions).length===2&&shifts.every(({id})=>valid(versions[id])),'Обновите прежний состав смены.');
    for(const {id} of shifts)sources[id]=versions[id];
  }
  if(body.fromDurationVersion!==undefined){
    check(valid(body.fromDurationVersion),'Обновите состав кухни.');
    sources[body.shift==='full'?'half':'full']=body.fromDurationVersion;
  }
  return sources;
}

export async function saveSchedule(db,viewer,body){
  const {branch,day,shift,area,version}=body;
  await validate(db,viewer,branch,day);
  check(departments.includes(area),'Выберите направление.');
  check(canEdit(viewer),'Ваша роль не может изменять это направление.',403);
  const legacy=area==='kitchen'&&shifts.some(s=>s.id===shift);
  if(legacy)check(body.legacyRemove===true,'График кухни изменился. Обновите приложение, чтобы выбрать целую смену или полсмены.',409);
  else check(scheduleSlots(area).some(s=>s.id===shift)&&!body.legacyRemove,'Выберите смену и направление.');
  const duration=area==='kitchen'&&isKitchenDuration(shift);
  check(duration||(body.legacyVersions===undefined&&body.fromDurationVersion===undefined),'Перенос доступен для смены кухни.');
  const sources=duration?transferVersions(body):{};
  const sourceJson=JSON.stringify(sources),moving=Object.keys(sources).length>0;
  check(Number.isSafeInteger(version)&&version>=0,'Откройте смену заново.');
  check(Array.isArray(body.members),'Выберите сотрудников.');
  check(legacy||body.members.length<=shiftCapacity,'Можно назначить до четырёх сотрудников.');
  const requested=body.members.map(id=>str(id,200)).sort();
  check(new Set(requested).size===requested.length,'В списке есть повторяющийся сотрудник.');
  const ids=JSON.stringify(requested),key=[branch,day,shift,area],writeId=crypto.randomUUID();

  // D1 serializes each batch. Check all authorisation, eligibility, capacity,
  // source and target revisions before the first write, then guard every step by write_id.
  const actor=`SELECT 1 FROM members p LEFT JOIN role_profiles r ON r.id=p.role
    WHERE p.id=? AND p.active_format='brew' AND p.role=? AND COALESCE(r.version,0)=?
      AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)) AND ${brewMember}`;
  const actorArgs=[viewer.id,viewer.role,roleProfile(viewer).version,Number(Boolean(viewer.is_owner))];
  const rules=[];
  if(legacy){
    // Historical morning/evening rosters may only shrink.
    rules.push([`NOT EXISTS(SELECT value FROM json_each(?) EXCEPT SELECT member_id FROM schedule_assignments WHERE ${scope})`,ids,...key]);
  }else{
    rules.push([`NOT EXISTS(SELECT 1 FROM json_each(?) wanted WHERE NOT EXISTS (
      SELECT 1 FROM (${eligible}) e WHERE e.id=wanted.value AND e.role_area IN (SELECT value FROM json_each(?))))`,
      ids,defaults,JSON.stringify(qualified(area))]);
    const overlaps=duration?'1':"(a.shift=? OR a.shift IN ('full','half'))";
    rules.push([`NOT EXISTS(SELECT 1 FROM schedule_assignments a WHERE a.day=? AND ${overlaps}
      AND NOT (a.branch=? AND a.area=? AND (a.shift=? OR a.shift IN (SELECT key FROM json_each(?))))
      AND a.member_id IN (SELECT value FROM json_each(?)))`,day,...(duration?[]:[shift]),branch,area,shift,sourceJson,ids]);
  }
  if(moving){
    rules.push([`NOT EXISTS(SELECT 1 FROM json_each(?) source WHERE source.value<>COALESCE((
      SELECT version FROM schedule_shifts WHERE branch=? AND day=? AND area=? AND shift=source.key),0))`,sourceJson,branch,day,area]);
  }
  if(duration){
    const local="FROM schedule_assignments WHERE branch=? AND day=? AND area='kitchen'";
    // Count both duration groups and preserved historic members by person. A manager
    // can still reduce or convert an oversized legacy day without adding new people.
    rules.push([`((SELECT COUNT(*) FROM (SELECT value FROM json_each(?) UNION SELECT member_id ${local} AND shift<>?))<=?
      OR NOT EXISTS(SELECT value FROM json_each(?) EXCEPT SELECT member_id ${local}))`,
      ids,branch,day,shift,shiftCapacity,ids,branch,day]);
  }
  const guard=`EXISTS(SELECT 1 FROM schedule_shifts WHERE ${scope} AND write_id=?)`;
  const guardArgs=[...key,writeId];
  const sourceScope='branch=? AND day=? AND area=? AND shift IN (SELECT key FROM json_each(?))';
  const sourceArgs=[branch,day,area,sourceJson];
  const operations=[
    db.prepare(`INSERT INTO schedule_shifts(branch,day,shift,area,version,write_id)
      SELECT ?,?,?,?,1,? WHERE (?=0 OR EXISTS(SELECT 1 FROM schedule_shifts WHERE ${scope} AND version=?))
        AND EXISTS(${actor}) AND ${rules.map(([sql])=>sql).join(' AND ')}
      ON CONFLICT(branch,day,shift,area) DO UPDATE SET version=version+1,write_id=excluded.write_id WHERE version=?`)
      .bind(...key,writeId,version,...key,version,...actorArgs,...rules.flatMap(([, ...args])=>args),version)
  ];
  if(moving){
    operations.push(
      db.prepare(`UPDATE schedule_shifts SET version=version+1,write_id=? WHERE ${sourceScope} AND ${guard}
        AND EXISTS(SELECT 1 FROM schedule_assignments a WHERE a.branch=schedule_shifts.branch AND a.day=schedule_shifts.day
          AND a.area=schedule_shifts.area AND a.shift=schedule_shifts.shift AND a.member_id IN (SELECT value FROM json_each(?)))`)
        .bind(writeId,...sourceArgs,...guardArgs,ids),
      db.prepare(`DELETE FROM schedule_assignments WHERE ${sourceScope} AND ${guard} AND member_id IN (SELECT value FROM json_each(?))`)
        .bind(...sourceArgs,...guardArgs,ids)
    );
  }
  if(legacy){
    // A pending member is hidden in the editor. Preserve that row when removing
    // other staff from a historical roster rather than deleting invisible entries.
    operations.push(db.prepare(`DELETE FROM schedule_assignments WHERE ${scope} AND ${guard}
      AND member_id NOT IN (SELECT value FROM json_each(?))
      AND member_id IN (SELECT p.id FROM members p LEFT JOIN staff_registration sr ON sr.member_id=p.id
        WHERE sr.approval_status='approved' OR p.role='removed')`).bind(...key,...guardArgs,ids));
  }else{
    operations.push(db.prepare(`DELETE FROM schedule_assignments WHERE ${scope} AND ${guard}`).bind(...key,...guardArgs),
      db.prepare(`INSERT INTO schedule_assignments(branch,day,shift,area,member_id) SELECT ?,?,?,?,value FROM json_each(?)
        WHERE ${guard}`).bind(...key,ids,...guardArgs));
  }
  const [result]=await db.batch(operations);
  if(result.meta.changes)return {};
  const roster=legacy?db.prepare(shiftMembers+' AND a.day=? AND a.shift=? AND a.area=?').bind(...key):
    db.prepare('SELECT member_id AS id FROM schedule_assignments WHERE '+scope).bind(...key);
  const [current,stillAuthorized]=await Promise.all([
    list(roster),
    db.prepare(actor).bind(...actorArgs).first()
  ]);
  check(stillAuthorized,'Права на составление графика изменились. Откройте график заново.',403);
  if(JSON.stringify(current.map(person=>person.id).sort())===ids)return {};
  check(false,duration?'Состав изменился, сотрудник занят или на кухне уже четверо. Обновите график.':
    'Состав смены или доступ сотрудника изменился. Обновите график и проверьте занятость.',409);
}
