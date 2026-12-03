import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {isUnpaidMorningHalf} from '../src/schedule-rules.js';
import {parseRosterProjection} from '../src/server/roster-xlsx.js';
import {kitchenUnassigned,prepKitchen,projectionWindow,publicationBranches,publishedSchedule,publishProjection} from '../src/server/schedule-projection.js';
import {refreshStaffScheduleExport} from '../src/server/schedule-staff-export.js';
import {makeRosterWorkbook} from './fixtures/roster-xlsx.mjs';

const now=Date.parse('2032-01-03T12:00Z');
const {from,toExclusive}=projectionWindow(now);
const day='2032-01-05';
const code='0.5унеопл';
const viewer={role:'cook',staff_access:true,active_format:'brew'};
const rich=runs=>({type:'t="inlineStr"',xml:'<is>'+runs.map(([text,color])=>
  '<r>'+(color?'<rPr><color rgb="'+color+'"/></rPr>':'')+'<t>'+text+'</t></r>').join('')+'</is>'});

function parseCell(mark,style,files={}){
  const otherRows=Array.from({length:31},()=>['Вспомогательная строка',[]]);
  const coloredName=rich([['Работник','FFFF0000']]);
  const workbook=makeRosterWorkbook(from,{
    bar:{staff:[['Участник Б',['У','В','У'],[0,1,2]]]},
    ess:{staff:[['Участник Е',['В'],2]]},
    kitchen:{staff:[...otherRows,[coloredName,['ЗЦ',1,mark,1],[0,3,style,2]]]},files
  });
  return parseRosterProjection(workbook,from,toExclusive);
}

test('the same unpaid D35 stays in the general kitchen until its own text has one reviewed color, then moves once per import',async t=>{
  const db=database();
  t.after(()=>db.close());
  const scenarios=[
    [code,0,kitchenUnassigned],
    [rich([['0.5у','FFFF0000'],['неопл','FF9900FF']]),3,kitchenUnassigned],
    [rich([['0.5у','FFFF0000'],['неопл']]),0,kitchenUnassigned],
    [code,5,kitchenUnassigned],
    [code,3,'oktyabrya'],
    [rich([['0.5у','FF9900FF'],['неопл','FF9900FF']]),3,'kirova'],
    [code,2,'essentuki'],
    [code,4,prepKitchen],
    [code,0,kitchenUnassigned]
  ];
  let revision=0;
  for(const [mark,style,branch] of scenarios){
    const {rows,assignments,diagnostics}=parseCell(mark,style);
    assert.deepEqual(assignments.filter(a=>a.department==='bar').map(a=>[a.source.sheet,a.mark,a.venue]).sort(),[
      ['Бар Ессы','В','essentuki'],['Бар','В','kirova'],['Бар','У','oktyabrya']
    ]);
    assert.deepEqual(diagnostics.excluded.map(d=>[d.source.sheet,d.reason]),[['Бар','unmapped_color']]);
    assert.equal(assignments.find(a=>a.source.sheet==='Кухня'&&a.mark==='ЗЦ').venue,kitchenUnassigned);
    const cells=assignments.filter(a=>a.source.sheet==='Кухня'&&a.source.cell==='D35');
    assert.equal(cells.length,1);
    const [cell]=cells;
    assert.deepEqual([cell.date,cell.mark,cell.duration,cell.shift,cell.venue],[day,code,0.5,'half',branch]);
    assert.ok(isUnpaidMorningHalf(cell.mark));
    if(branch===kitchenUnassigned)assert.deepEqual([cell.line,cell.confidence],[35,'unassigned_location']);

    const input={expectedRevision:revision,rows};
    const publication=await publishProjection(db,input,now);
    revision=publication.revision;
    assert.equal((await publishProjection(db,input,now)).revision,revision);
    const week=await publishedSchedule(db,viewer,{sheet:'kitchen',day},now);
    const inWeek=week.rows.filter(r=>r.code===code);
    assert.deepEqual(inWeek.map(r=>[r.day,r.branch]),[[day,branch]]);
    if(branch===kitchenUnassigned)assert.equal(inWeek[0].line,35);
    for(const cafe of publicationBranches){
      const result=await publishedSchedule(db,viewer,{branch:cafe,area:'kitchen',from:day,to:day},now);
      assert.equal(result.rows.filter(r=>r.code===code).length,cafe===branch?1:0);
    }
    await refreshStaffScheduleExport(db,now);
    const exported=await db.prepare('SELECT branch FROM schedule_staff_export WHERE day=? AND area=? AND code=?')
      .bind(day,'kitchen',code).all();
    assert.deepEqual(exported.results.map(r=>r.branch),branch===kitchenUnassigned?[]:[branch]);
    assert.equal((await refreshStaffScheduleExport(db,now)).changed,false);
  }
});

test('a workbook default, colored cell fill, or disabled font override cannot assign a kitchen venue',()=>{
  const styles='<styleSheet><fonts><font><color rgb="FFFF0000"/></font><font><color rgb="FF9900FF"/></font></fonts>'+
    '<fills><fill><patternFill patternType="solid"><fgColor rgb="FF783F04"/></patternFill></fill></fills>'+
    '<cellXfs><xf fontId="0"/><xf fontId="0" fillId="0" applyFill="1"/>'+
    '<xf fontId="1" applyFont="0"/><xf fontId="1" applyFont="false"/></cellXfs></styleSheet>';
  for(const style of [0,1,2,3]){
    const {assignments}=parseCell(code,style,{'xl/styles.xml':styles});
    const d35=assignments.filter(a=>a.source.sheet==='Кухня'&&a.source.cell==='D35');
    assert.deepEqual(d35.map(a=>[a.venue,a.line]),[[kitchenUnassigned,35]]);
  }
});

test('kitchen groups after separators, unpaid full shifts and a dated review share one saved snapshot',async t=>{
  const db=database();t.after(()=>db.close());
  function roster(style,extra){
    return parseRosterProjection(makeRosterWorkbook(from,{kitchen:{staff:[
      ['Первый',['1неопл'],3],[null,[]],[null,[]],
      ['Второй',[1,null,extra],[style,0,2]],['Третий',['ЗЦ'],4],['Четвёртый',[null,'ЗЦ'],1],
      ['Итого',[]],['Служебное',[1],2]
    ]}}),from,toExclusive);
  }
  const first=roster(0,'личное примечание');
  assert.deepEqual(first.rows.filter(r=>r.area==='kitchen').map(r=>[r.name,r.branch,r.code]).sort(),[
    ['Первый','oktyabrya','1неопл'],['Второй',kitchenUnassigned,'1'],['Третий',prepKitchen,'ЗЦ'],['Четвёртый',kitchenUnassigned,'ЗЦ']
  ].sort());
  assert.deepEqual(first.diagnostics.review.map(r=>r.reason),['missing_color','unrecognized_mark','conflicting_location']);
  const put=(parsed,expectedRevision)=>publishProjection(db,{rows:parsed.rows,expectedRevision},now,{review:parsed.diagnostics.review});
  const read=async()=>publishedSchedule(db,viewer,{sheet:'kitchen',day:from,weeks:'2'},now);
  const state=await put(first,0),week=await read();
  assert.deepEqual(week.review,first.diagnostics.review.toSorted((a,b)=>a.day.localeCompare(b.day)||a.cell.localeCompare(b.cell)));
  assert.ok(!JSON.stringify(week).includes('личное примечание'));
  const other=await publishedSchedule(db,{...viewer,role:'barista'},{sheet:'bar',day:from},now);
  assert.deepEqual(other.review,[]);
  const same=await put(roster(0,null),state.revision);
  assert.equal(same.revision,state.revision);
  assert.ok(!(await read()).review.some(r=>r.reason==='unrecognized_mark'));
  await put(roster(2,null),same.revision);
  const fixed=await read();assert.equal(fixed.rows.find(r=>r.name==='Второй').branch,'essentuki');
  assert.deepEqual(fixed.review.map(r=>r.reason),['conflicting_location']);
});
