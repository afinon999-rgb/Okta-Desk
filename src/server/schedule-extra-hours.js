import {canDo,scheduleRecipeArea} from '../roles.js';
import {weekDates} from '../schedule-rules.js';
import {validDay} from '../shared.js';
import {workAreas} from '../collections.js';
import {check,list,pick,str} from './common.js';
import {uuid} from './media.js';
import {requireScheduleReader} from './schedule-projection.js';

const approvedStaff=`m.role NOT IN ('assistant','removed')
  AND (m.home_format='brew' OR m.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id))
  AND EXISTS(SELECT 1 FROM staff_registration s WHERE s.member_id=m.id AND s.approval_status='approved')`;

const roleValue=alias=>`(SELECT CASE WHEN id LIKE '%/waiter' THEN 'waiter' ELSE 'barista' END FROM settings WHERE id IN (
  'extra-hours-role/'||hex(json_array(${alias}.workspace,${alias}.area,${alias}.day,${alias}.member_id))||'/'||${alias}.write_id||'/'||${alias}.version||'/waiter',
  'extra-hours-role/'||hex(json_array(${alias}.workspace,${alias}.area,${alias}.day,${alias}.member_id))||'/'||${alias}.write_id||'/'||${alias}.version||'/barista'))`;
const rolePrefix=key=>'extra-hours-role/'+Array.from(new TextEncoder().encode(JSON.stringify(key)),n=>n.toString(16).padStart(2,'0')).join('').toUpperCase()+'/';

export async function scheduleExtraHours(db,viewer,input,write=false){
  requireScheduleReader(viewer);
  const area=pick(input.area,workAreas),permitted=scheduleRecipeArea(viewer);
  check(!permitted||area===permitted,'Нет доступа к графику этого направления.',403);
  const {day}=input;
  check(validDay(day),'Выберите день графика.');
  const manage=canDo(viewer,'schedule.manage',area);
  if(write){
    check(manage,'Дополнительные часы вносит руководитель направления.',403);
    const member=str(input.member_id,120),writeId=uuid(input.write_id),{version,minutes}=input;
    check(Number.isSafeInteger(minutes)&&minutes>=0&&minutes<=1440,'Укажите от 0 до 24 часов.');
    check(Number.isSafeInteger(version)&&version>=0,'Обновите дополнительные часы.');
    const key=[viewer.active_format,area,day,member];
    check(await db.prepare('SELECT 1 FROM members m WHERE m.id=? AND '+approvedStaff).bind(member).first(),'Сотрудник недоступен.',404);
    const previous=area==='bar'?await db.prepare(`SELECT minutes,${roleValue('h')} AS shift_role FROM schedule_extra_hours h WHERE workspace=? AND area=? AND day=? AND member_id=?`).bind(...key).first():null;
    const explicit=Object.hasOwn(input,'shift_role');
    check(!explicit||area==='bar','Роль на смене доступна только для бара.');
    check(!explicit||['','waiter','barista'].includes(input.shift_role),'Выберите роль на смене.');
    check(!explicit||minutes>0||input.shift_role==='','При нуле часов снимите роль.');
    check(!explicit||minutes===0||input.shift_role!==''||(previous?.minutes>0&&!previous.shift_role),'Выберите роль на смене.');
    const role=minutes===0?'':explicit?input.shift_role:previous?.shift_role||'';
    const prefix=rolePrefix(key),marker=prefix+writeId+'/'+(version+1)+'/'+(role||'none');
    const guard='EXISTS(SELECT 1 FROM settings WHERE id=?)';
    const result=await db.batch([
      db.prepare(`INSERT INTO schedule_extra_hours(workspace,area,day,member_id,minutes,version,write_id)
        SELECT ?,?,?,?,?,1,? FROM members m WHERE m.id=? AND `+approvedStaff+`
        AND (?=0 OR EXISTS(SELECT 1 FROM schedule_extra_hours WHERE workspace=? AND area=? AND day=? AND member_id=?))
        ON CONFLICT(workspace,area,day,member_id) DO UPDATE SET minutes=excluded.minutes,
          version=schedule_extra_hours.version+1,write_id=excluded.write_id
        WHERE schedule_extra_hours.version=? AND schedule_extra_hours.write_id<>excluded.write_id`)
        .bind(...key,minutes,writeId,member,version,...key,version),
      // Claim metadata only when the immediately preceding CAS wrote a row.
      // A retry with different role/minutes must never acquire this marker.
      ...(area==='bar'?[db.prepare('INSERT OR IGNORE INTO settings(id) SELECT ? WHERE changes()=1').bind(marker),
      db.prepare(`DELETE FROM settings WHERE id>=? AND id<? AND id<>? AND ${guard}`).bind(prefix,prefix+'~',marker,marker),
      db.prepare("DELETE FROM settings WHERE id=? AND ?='none'").bind(marker,role||'none')]:[]),
      db.prepare(`SELECT minutes,version,write_id${area==='bar'?','+roleValue('h')+' AS shift_role':''} FROM schedule_extra_hours h WHERE workspace=? AND area=? AND day=? AND member_id=?`).bind(...key)
    ]);
    const change=result[0],saved=result.at(-1).results[0];
    check(change.meta.changes||saved?.version===version+1&&saved.write_id===writeId&&saved.minutes===minutes&&(saved.shift_role||'')===role,
      'Дополнительные часы изменились. Обновите список.',409);
    return {version:saved.version};
  }
  const dates=weekDates(day);
  const items=await list(db.prepare(`SELECT h.day,h.member_id,h.minutes,h.version,m.name${area==='bar'?','+roleValue('h')+' AS shift_role':''} FROM schedule_extra_hours h
    JOIN members m ON m.id=h.member_id WHERE h.workspace=? AND h.area=? AND h.day BETWEEN ? AND ?
    AND (${manage?'1=1':'h.member_id=?'}) ORDER BY m.name,h.day`).bind(viewer.active_format,area,dates[0],dates.at(-1),...(manage?[]:[viewer.id])));
  const people=manage?await list(db.prepare('SELECT id,name FROM members m WHERE '+approvedStaff+' ORDER BY name,id')):[];
  return {items,people,manage};
}
