import {cafeDay,dayDelta,validDay} from '../shared.js';
import {canReadStaffSchedule,scheduleRecipeArea} from '../roles.js';
import {check,json,sha256} from './common.js';
import {centeredRosterPeriods,compactUnpaidKitchenCode,rosterHistoryDays,isUnpaidKitchenShift,isUnpaidMorningHalf,unpaidFullCode,unpaidMorningHalfCode,weekDates} from '../schedule-rules.js';

// Only source columns and marks reviewed for employee display belong in this projection.
export const publicationBranches=Object.freeze(['kirova','oktyabrya','essentuki','yam']);
// An unassigned row belongs to the kitchen sheet but carries no verified café.
export const kitchenUnassigned='kitchen_unassigned',prepKitchen='internal:prep-kitchen';
export const reviewedLocation=(branch,area)=>publicationBranches.includes(branch)||(area==='kitchen'&&(branch===kitchenUnassigned||branch===prepKitchen));
const sheetScopes={
  bar:{area:'bar',branches:publicationBranches},
  pyatigorsk:{area:'bar',branches:['kirova','oktyabrya']},
  essentuki:{area:'bar',branches:['essentuki']},
  kitchen:{area:'kitchen',branches:[...publicationBranches,prepKitchen,kitchenUnassigned]}
};
const codes={
  bar:new Set(['У','В','УО','ВО','ФО','ФБ','Р','У+ВО','УО+В']),
  kitchen:new Set(['1','0.5','0.5У','0.5В',unpaidFullCode,unpaidMorningHalfCode,'ЗЦ'])
};
const fields='revision,digest,first_day,end_day,imported_at,entry_count,branch_ends';
const maxBytes=1024*1024,maxRows=6000;
const encoder=new TextEncoder();
// Some staff with the same display name have a single ordinal in the source.
const looksLikeName=/^\p{L}[\p{L}\p{M}’'.‑–-]*(?: \p{L}[\p{L}\p{M}’'.‑–-]*){0,4}(?: [1-9])?$/u;
export const isPublicationName=name=>typeof name==='string'&&name.length<=100&&looksLikeName.test(name)&&!/(?:https?|www)\./i.test(name);
export function isPublicationCode(area,code){
  if(typeof area!=='string'||!Object.hasOwn(codes,area)||typeof code!=='string'||code.length>12
    ||code!==code.trim()||/[\r\n\t]/u.test(code))return false;
  const mark=code.toUpperCase().replaceAll(',','.').replace(/ *\+ */g,'+');
  return codes[area].has(mark==='1.0'?'1':mark);
}
const compare=(a,b)=>a<b?-1:a>b?1:0;
const exactKeys=(object,keys)=>object&&typeof object==='object'&&!Array.isArray(object)
  &&Object.keys(object).length===keys.length&&keys.every(key=>Object.hasOwn(object,key));

export function projectionWindow(now=Date.now()){
  const from=cafeDay(now);
  const [year,month,date]=from.split('-').map(Number);
  const lastOfTargetMonth=new Date(Date.UTC(year,month+3,0));
  lastOfTargetMonth.setUTCDate(Math.min(date,lastOfTargetMonth.getUTCDate()));
  return {from,toExclusive:lastOfTargetMonth.toISOString().slice(0,10)};
}
export function rosterWindow(now=Date.now()){
  const {from,toExclusive}=projectionWindow(now);
  return {from:dayDelta(from,-rosterHistoryDays),toExclusive};
}
function metadata(row,now){
  if(!row)return {revision:0,digest:null,count:0,...rosterWindow(now),imported_at:null};
  return {revision:row.revision,digest:row.digest,count:row.entry_count,from:row.first_day,toExclusive:row.end_day,imported_at:row.imported_at};
}
function visiblePublication(row,now){
  if(!row)return null;
  const window=rosterWindow(now);
  const from=row.first_day>window.from?row.first_day:window.from;
  const toExclusive=row.end_day<window.toExclusive?row.end_day:window.toExclusive;
  if(from>=toExclusive)return null;
  const latest=JSON.parse(row.branch_ends);
  const branches=publicationBranches.filter(id=>latest[id]>=from);
  return branches.length||latest[prepKitchen]>=from||latest[kitchenUnassigned]>=from?{from,toExclusive,imported_at:row.imported_at,revision:row.revision,branches}:null;
}
const readMetadata=db=>db.prepare('SELECT '+fields+' FROM schedule_publication WHERE id=1');
export async function projectionStatus(db,now=Date.now()){
  return metadata(await readMetadata(db).first(),now);
}
export async function publishedSummary(db,now=Date.now()){
  return visiblePublication(await readMetadata(db).first(),now);
}
function cleanRows(entries,bounds){
  check(Array.isArray(entries)&&entries.length>0&&entries.length<=maxRows,'Публикация должна содержать от 1 до 6000 записей.',422);
  const seen=new Set();
  const result=entries.map(entry=>{
    const unassigned=entry?.branch===kitchenUnassigned;
    const hasLine=entry?.area==='kitchen'&&(unassigned||Object.hasOwn(entry,'line'));
    const keys=['branch','area','day','code','name',...(hasLine?['line']:[])];
    check(exactKeys(entry,keys),'В записи графика есть неизвестные или пропущенные поля.',422);
    const {branch,area,day,name,line}=entry;
    const code=area==='kitchen'?compactUnpaidKitchenCode(entry.code):entry.code;
    if(hasLine)check(Number.isInteger(line)&&line>=1&&line<=10000,'Укажите строку кухонного графика.',422);
    check(typeof area==='string'&&Object.hasOwn(codes,area)&&reviewedLocation(branch,area),'Укажите разрешённую точку и направление.',422);
    check(validDay(day)&&day>=bounds.from&&day<bounds.toExclusive,'Дата находится вне трёхмесячного окна публикации.',422);
    check(isPublicationCode(area,code),'Отметка смены не входит в согласованный справочник.',422);
    check(isPublicationName(name),'Проверьте отображаемое имя сотрудника.',422);
    const display=name.normalize('NFC');
    const key=[branch,area,day,display.toLowerCase(),line||''].join('/');
    check(!seen.has(key),'В одной ячейке графика несколько записей. Уточните их в источнике.',422);
    seen.add(key);
    return {day,branch,area,code,name:display,...(hasLine&&{line})};
  });
  return result.sort((a,b)=>compare(a.branch,b.branch)||compare(a.day,b.day)||compare(a.area,b.area)||compare(a.name,b.name)||compare(a.line||0,b.line||0));
}
export async function publishProjection(db,input,now=Date.now(),{refreshLease,review}={}){
  check(exactKeys(input,['expectedRevision','rows'])&&Number.isSafeInteger(input.expectedRevision)&&input.expectedRevision>=0,
    'Передайте текущую ревизию и записи графика.',422);
  const {from,toExclusive}=rosterWindow(now);
  const rows=cleanRows(input.rows,{from,toExclusive});
  // A cell key is the reviewed venue, date and department/name. Grouped storage
  // allows the authenticated schedule view to select only the chosen venue and days.
  const calendar={},branchEnds={};
  for(const {day,branch,area,code,name,line} of rows){
    const days=calendar[branch]??={};
    (days[day]??=[]).push({area,code,name,...(line&&{line})});
    branchEnds[branch]=day;
  }
  const payload=JSON.stringify(calendar);
  check(encoder.encode(payload).byteLength<=maxBytes,'Публикация слишком велика.',413);
  const digest=await sha256(from+'\n'+toExclusive+'\n'+payload);
  // Both reads and writes in the batch see one snapshot. The caller cannot create
  // a missing row with a stale revision or clobber a later, different import.
  const lease=refreshLease===undefined?null:db.prepare('SELECT 1 AS held FROM schedule_refresh_job WHERE id=1 AND token=? AND lease_until>?');
  const leaseArgs=lease?[refreshLease,Date.now()]:[];
  const guard=lease?' AND EXISTS(SELECT 1 FROM schedule_refresh_job WHERE id=1 AND token=? AND lease_until>?)':'';
  // Row 2 holds the review list from a manual import. Tie it to the confirmed
  // revision and digest so legacy imports and concurrent refreshes cannot mix snapshots.
  const reviewWrites=[];
  if(review!==undefined){
    const value=JSON.stringify(review);
    check(Array.isArray(review)&&review.length<=maxRows&&encoder.encode(value).byteLength<=maxBytes,'Список уточнений слишком велик.',413);
    reviewWrites.push(db.prepare(`INSERT INTO schedule_publication(id,revision,digest,first_day,end_day,imported_at,entry_count,branch_ends,rosters)
      SELECT 2,revision,digest,first_day,end_day,?,?, '{}',? FROM schedule_publication
      WHERE id=1 AND digest=? AND revision IN (?,?)${guard}
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,digest=excluded.digest,first_day=excluded.first_day,
        end_day=excluded.end_day,imported_at=excluded.imported_at,entry_count=excluded.entry_count,rosters=excluded.rosters
      WHERE revision<>excluded.revision OR digest<>excluded.digest OR rosters<>excluded.rosters`)
      .bind(now,review.length,value,digest,input.expectedRevision,input.expectedRevision+1,...leaseArgs));
  }
  const [write,after,leaseState]=await db.batch([
    db.prepare(`INSERT INTO schedule_publication(id,revision,digest,first_day,end_day,imported_at,entry_count,branch_ends,rosters)
      SELECT 1,1,?,?,?,?,?,?,? WHERE (?=0 OR EXISTS(SELECT 1 FROM schedule_publication WHERE id=1 AND revision=?))${guard}
      ON CONFLICT(id) DO UPDATE SET revision=revision+1,digest=excluded.digest,first_day=excluded.first_day,
        end_day=excluded.end_day,imported_at=excluded.imported_at,entry_count=excluded.entry_count,
        branch_ends=excluded.branch_ends,rosters=excluded.rosters WHERE revision=? AND digest<>excluded.digest`)
      .bind(digest,from,toExclusive,now,rows.length,JSON.stringify(branchEnds),payload,input.expectedRevision,input.expectedRevision,...leaseArgs,input.expectedRevision),
    readMetadata(db),...(lease?[lease.bind(...leaseArgs)]:[]),...reviewWrites
  ]);
  check(!lease||leaseState.results.length===1,'Срок обновления истёк. Дождитесь следующей синхронизации.',409);
  const row=after.results[0];
  check(write.meta.changes===1||row?.digest===digest&&input.expectedRevision<=row.revision,
    'Изменилась ревизия публикации. Сверьте изменения перед повтором.',409);
  return metadata(row,now);
}

export function requireScheduleReader(viewer){
  check(canReadStaffSchedule(viewer),'График доступен одобренным сотрудникам Окта-Брю.',403);
}

export async function publishedSchedule(db,viewer,params,now=Date.now()){
  requireScheduleReader(viewer);
  const detailArea=scheduleRecipeArea(viewer);
  const scope=Object.hasOwn(sheetScopes,params.sheet)?sheetScopes[params.sheet]:null;
  let {branch,area,from,to}=params,week;
  const window=rosterWindow(now);
  if(params.sheet!==undefined){
    check(scope&&validDay(params.day)&&branch===undefined&&area===undefined,'Выберите лист и день графика.');
    const min=window.from,max=dayDelta(window.toExclusive,-1);
    const day=params.day<min?min:params.day>max?max:params.day;
    check(params.weeks===undefined||['1','2'].includes(params.weeks),'Выберите одну или две недели.');
    check(params.period===undefined||Object.hasOwn(centeredRosterPeriods,params.period)&&params.weeks===undefined,'Выберите один период графика.');
    let windowDays;
    if(params.period!==undefined){
      const days=centeredRosterPeriods[params.period];
      windowDays=Array.from({length:2*days+1},(_,i)=>dayDelta(day,i-days));
    }else{
      const firstWeek=weekDates(day);
      windowDays=params.weeks==='2'?[...firstWeek,...firstWeek.map(date=>dayDelta(date,7))]:firstWeek;
    }
    const dates=windowDays.filter(date=>date>=min&&date<=max);
    week={day,min,max,dates};
    from=dates[0];to=dates.at(-1);area=scope.area;
  }else{
    check(publicationBranches.includes(branch)&&(area===undefined||Object.hasOwn(codes,area)),'Выберите опубликованную точку и направление.');
    check(validDay(from)&&validDay(to)&&from<=to&&to<=dayDelta(from,92),'Укажите период до трёх месяцев.');
  }
  const showDetails=department=>!detailArea||detailArea===department;
  const reviewQuery=scope&&showDetails(area)?db.prepare(`SELECT issue.value AS detail FROM schedule_publication r
    JOIN schedule_publication p ON p.id=1 AND r.digest=p.digest AND r.revision=p.revision JOIN json_each(r.rosters) issue
    WHERE r.id=2 AND issue.value->>'$.area'=? AND issue.value->>'$.day' BETWEEN ? AND ?
    AND (? IN ('kitchen','bar') OR issue.value->>'$.sheet'=?)
    ORDER BY issue.value->>'$.day',issue.value->>'$.cell'`).bind(area,from,to,params.sheet,params.sheet==='essentuki'?'Бар Ессы':'Бар'):null;
  const [snapshot,days,issues]=await db.batch([readMetadata(db),
    db.prepare(`SELECT days.key AS day,station.key AS branch,days.value AS shifts
      FROM schedule_publication p JOIN json_each(p.rosters) station JOIN json_each(station.value) days
      WHERE p.id=1 AND station.key IN (SELECT value FROM json_each(?))
      AND days.key BETWEEN ? AND ? AND days.key>=? AND days.key<? ORDER BY days.key,station.key`)
      .bind(JSON.stringify(scope?scope.branches:[branch]),from,to,window.from,window.toExclusive),...(reviewQuery?[reviewQuery]:[])
  ]);
  // The publisher stores each day's shifts in department/name order.
  const rows=[];
  for(const {day,branch,shifts} of days.results){
    for(const entry of JSON.parse(shifts)){
      if(area&&entry.area!==area)continue;
      const {name,line}=entry;
      // Cross-department readers see the same working time without payroll marks.
      const showPay=showDetails(entry.area)||!isUnpaidKitchenShift(entry.code);
      const code=showPay?entry.code:isUnpaidMorningHalf(entry.code)?'0.5У':'1';
      rows.push({day,branch,area:entry.area,code,name,...line&&{line}});
    }
  }
  return {publication:visiblePublication(snapshot.results[0],now),rows,...(week&&{week,review:issues?issues.results.map(r=>JSON.parse(r.detail)):[]})};
}
async function readImportBody(req){
  check(req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()==='application/json','Требуется JSON.',415);
  check(Number(req.headers.get('Content-Length')||0)<=maxBytes,'Публикация слишком велика.',413);
  const reader=req.body?.getReader();check(reader,'Передайте снимок графика.');
  const chunks=[];let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>maxBytes){await reader.cancel();check(false,'Публикация слишком велика.',413);}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const body=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}catch{check(false,'Неверный JSON.');}
}
export async function scheduleImport(req,env){
  check(req.method==='GET'||req.method==='POST','Метод недоступен.',405);
  const expected=env.OKTA_SCHEDULE_IMPORT_KEY;
  check(typeof expected==='string'&&/^[A-Za-z0-9_-]{32,128}$/.test(expected),'Импорт графика не подключён.',503);
  const match=/^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.get('Authorization')||'');
  check(match,'Нужен ключ публикации графика.',401);
  const [a,b]=await Promise.all([expected,match[1]].map(key=>crypto.subtle.digest('SHA-256',encoder.encode(key)).then(d=>new Uint8Array(d))));
  let difference=0;for(let i=0;i<a.length;i++)difference|=a[i]^b[i];
  check(difference===0,'Ключ публикации графика недействителен.',401);
  if(req.method==='GET')return json(await projectionStatus(env.DB));
  return json(await publishProjection(env.DB,await readImportBody(req)));
}
