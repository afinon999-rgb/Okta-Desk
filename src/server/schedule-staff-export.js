import {check,sha256} from './common.js';
import {brewMember} from './conversations.js';
import {isPublicationCode,isPublicationName,projectionWindow,rosterWindow,publicationBranches,kitchenUnassigned,prepKitchen,reviewedLocation} from './schedule-projection.js';
import {shiftCapacity} from '../schedule-rules.js';
import {validDay} from '../shared.js';

const staffSheetBranches=publicationBranches.filter(branch=>branch!=='yam');
const branchList=JSON.stringify(staffSheetBranches);
const maxDeskRows=93*publicationBranches.length*shiftCapacity*3;
const rowsPerWrite=384;
const metaFields='revision,digest,first_day,end_day,row_count';

// The exact same ordered SQLite value is read and compared inside the committing
// transaction. Concurrent renames, removals or roster changes invalidate the build.
// Only reviewed cells are selected. Unknown names retain their shift as "Сотрудник".
const localSnapshot=`SELECT json_group_array(json_array(day,branch,area,code,name)) AS rows_json FROM (
  SELECT a.day,a.branch,a.area,CASE a.shift WHEN 'first' THEN 'У' WHEN 'second' THEN 'В'
    WHEN 'full' THEN '1' WHEN 'half' THEN '0.5' END AS code,
    CASE WHEN length(p.name) BETWEEN 1 AND 100 AND p.name<>p.id THEN p.name ELSE 'Сотрудник' END AS name
  FROM schedule_assignments a JOIN members p ON p.id=a.member_id
  JOIN venues v ON v.id=a.branch AND v.workspace='brew'
  WHERE a.day>=? AND a.day<? AND a.branch IN (SELECT value FROM json_each(?)) AND ${brewMember}
    AND ((a.area='bar' AND a.shift IN ('first','second')) OR (a.area='kitchen' AND a.shift IN ('full','half')))
  ORDER BY a.day,a.branch,a.area,code,name LIMIT ${maxDeskRows+1}
)`;
const readMeta=db=>db.prepare('SELECT '+metaFields+' FROM schedule_staff_export_meta WHERE id=1');
const heldLease=`SELECT 1 FROM schedule_refresh_job WHERE id=1 AND status='running' AND token=?
  AND lease_until>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)`;
const compareRows=(a,b)=>{
  for(let i=0;i<a.length;i++){if(a[i]!==b[i])return a[i]<b[i]?-1:1;}
  return 0;
};

function exportRows(publication,local,bounds){
  const rows=[];
  let sourceCount=0;
  const branchEnds={};
  for(const [branch,days] of Object.entries(JSON.parse(publication.rosters))){
    const mapped=publicationBranches.includes(branch)||branch===prepKitchen;
    check(mapped||branch===kitchenUnassigned,'Неизвестная точка в публикации.',409);
    for(const [day,entries] of Object.entries(days)){
      check(validDay(day)&&day>=publication.first_day&&day<publication.end_day&&Array.isArray(entries)&&entries.length>0,
        'Проверьте даты опубликованного графика.',409);
      if(!branchEnds[branch]||day>branchEnds[branch])branchEnds[branch]=day;
      for(const {area,code,name,line} of entries){
        if(!mapped||line!==undefined)check(area==='kitchen'&&Number.isInteger(line)&&line>=1&&line<=10000,'Проверьте строку кухни.',409);
        check(reviewedLocation(branch,area)&&isPublicationCode(area,code)&&isPublicationName(name),'Проверьте содержимое опубликованного графика.',409);
        sourceCount++;
        if(mapped&&branch!=='yam'&&day>=bounds.from&&day<bounds.toExclusive){
          const display=name.normalize('NFC')+(line?' (строка '+line+')':'');
          rows.push([day,branch,'google',area,code,display]);
        }
      }
    }
  }
  const storedEnds=JSON.parse(publication.branch_ends);
  check(sourceCount===publication.entry_count&&sourceCount>0&&Object.keys(branchEnds).length===Object.keys(storedEnds).length
    &&Object.entries(branchEnds).every(([branch,day])=>storedEnds[branch]===day),'Получена неполная публикация графика.',409);
  check(local.length<=maxDeskRows,'Превышен размер рабочего графика.',409);
  for(const [day,branch,area,code,name] of local){
    check(validDay(day),'Проверьте дату назначения в графике.',409);
    rows.push([day,branch,'desk',area,code,isPublicationName(name)?name.normalize('NFC'):'Сотрудник']);
  }
  return rows.sort(compareRows);
}

export async function refreshStaffScheduleExport(db,now=Date.now(),{lastKnown=false,refreshLease}={}){
  const bounds=projectionWindow(Number(now));
  const range=[bounds.from,bounds.toExclusive,branchList];
  const [previous,published,desk,stored]=await db.batch([
    readMeta(db),
    db.prepare('SELECT revision,digest,first_day,end_day,imported_at,entry_count,branch_ends,rosters FROM schedule_publication WHERE id=1'),
    db.prepare(localSnapshot).bind(...range),
    db.prepare('SELECT COUNT(*) AS n, MIN(row_no) AS first, MAX(row_no) AS last FROM schedule_staff_export')
  ]);
  const prior=previous.results[0],source=published.results[0],localJson=desk.results[0].rows_json;
  check(source&&source.revision>0&&Number.isSafeInteger(source.imported_at),'Нужна проверенная публикация графика.',409);
  const original=projectionWindow(source.imported_at);
  const knownStart=source.first_day===original.from||source.first_day===rosterWindow(source.imported_at).from;
  check(knownStart&&source.end_day===original.toExclusive&&
    (lastKnown?original.from<=bounds.from:original.from===bounds.from),'Нужна актуальная публикация графика.',409);
  check(await sha256(source.first_day+'\n'+source.end_day+'\n'+source.rosters)===source.digest,'Проверьте целостность публикации графика.',409);
  const rows=exportRows(source,JSON.parse(localJson),bounds);
  // Public format: sha256 of compact UTF-8 JSON [first_day, end_day, ordered tuple rows].
  const digest=await sha256(JSON.stringify([bounds.from,bounds.toExclusive,rows]));
  const size=stored.results[0];
  const leaseGuard=refreshLease===undefined?'':' AND EXISTS('+heldLease+')';
  const leaseArgs=refreshLease===undefined?[]:[refreshLease];
  const shapeMatches=size.n===rows.length&&(!size.n||size.first===1&&size.last===rows.length);
  if(prior?.digest===digest&&prior.row_count===rows.length&&shapeMatches){
    if(leaseGuard)check(await db.prepare(heldLease).bind(refreshLease).first(),'Срок обновления графика истёк.',409);
    return {...prior,changed:false};
  }
  const revision=(prior?.revision||0)+1;
  const commit=[
    db.prepare(`INSERT INTO schedule_staff_export_meta(id,revision,digest,first_day,end_day,row_count)
      SELECT 1,?,?,?,?,? WHERE
      COALESCE((SELECT revision FROM schedule_staff_export_meta WHERE id=1),0)=?
      AND EXISTS(SELECT 1 FROM schedule_publication WHERE id=1 AND revision=?)
      AND (${localSnapshot})=?${leaseGuard}
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,digest=excluded.digest,
        first_day=excluded.first_day,end_day=excluded.end_day,row_count=excluded.row_count`)
      .bind(revision,digest,bounds.from,bounds.toExclusive,rows.length,revision-1,source.revision,...range,localJson,...leaseArgs)
  ];
  // Every chunk is nonempty. changes() carries the successful metadata claim
  // through the batch, so a losing concurrent builder never touches another generation.
  for(let start=0;start<rows.length;start+=rowsPerWrite){
    commit.push(db.prepare(`INSERT OR REPLACE INTO schedule_staff_export(row_no,day,branch,source,area,code,name)
      SELECT ?+item.key+1,item.value->>0,item.value->>1,item.value->>2,item.value->>3,item.value->>4,item.value->>5
      FROM json_each(?) item WHERE changes()>0`).bind(start,JSON.stringify(rows.slice(start,start+rowsPerWrite))));
  }
  commit.push(db.prepare('DELETE FROM schedule_staff_export WHERE changes()>0 AND (row_no<1 OR row_no>?)').bind(rows.length));
  const results=await db.batch([...commit,readMeta(db),...(leaseGuard?[db.prepare(heldLease).bind(refreshLease)]:[])]);
  if(leaseGuard)check(results.at(-1).results.length===1,'Срок обновления графика истёк.',409);
  const claim=results[0],current=results[commit.length].results[0];
  check(current?.digest===digest&&current.revision>=revision,'График изменился во время синхронизации. Повторите обновление.',409);
  return {...current,changed:claim.meta.changes===1};
}
