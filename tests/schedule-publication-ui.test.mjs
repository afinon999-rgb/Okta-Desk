import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleRoute,scheduleSelection,publishedPeople,unassignedKitchenCells} from '../src/client/schedule-publication.js';

const approved={staff_access:true,active_format:'brew'};
const places=[{id:'kirova',city:'pyatigorsk'},{id:'essentuki',city:'essentuki'},{id:'yam',city:'moscow'}];
test('unassigned kitchen references identify exact source rows and days only until a venue is confirmed',()=>{
  const dates=['2031-11-30','2031-12-01'],base={area:'kitchen',branch:'kitchen_unassigned',day:dates[0],line:35};
  const rows=[{...base,day:dates[1]},base,{...base,line:31},base,{...base,area:'bar'},
    {...base,branch:'kirova'},{...base,line:null},{...base,day:'2031-12-02'}];
  assert.deepEqual(unassignedKitchenCells(rows,dates),[
    {day:dates[0],line:31},{day:dates[0],line:35},{day:dates[1],line:35}
  ]);
  assert.deepEqual(unassignedKitchenCells([{...base,branch:'essentuki'}],dates),[]);
});

test('entry chooses the employee department and workplace, including venues with no connected roster',()=>{
  assert.deepEqual(scheduleSelection({...approved,workplace:'essentuki',profile:{area:'bar'}},'',places),{area:'bar',branch:'essentuki'});
  assert.deepEqual(scheduleSelection({...approved,role:'prepCook',workplace:'internal:prep-kitchen'},'',places),{area:'kitchen',branch:'internal:prep-kitchen'});
  assert.deepEqual(scheduleSelection({...approved,role:'cook',workplace:'yam'},'',places),{area:'kitchen',branch:'yam'});
  assert.deepEqual(scheduleSelection({...approved,role:'manager'},'',places),{area:'kitchen',branch:'all'});
  for(const role of ['other','courier','techSpecialist']){
    const person={...approved,role,workplace:'kirova'};
    assert.equal(scheduleSelection(person,'bar:kirova',places).area,'bar');
    assert.equal(scheduleSelection(person,'sheet-kitchen',places).area,'kitchen');
    assert.equal(scheduleSelection({...person,staff_access:false},'bar',places),null);
    assert.equal(scheduleSelection({...person,active_format:'fest'},'kitchen',places),null);
  }
});

test('existing sheet and local bookmarks open their published department and point',()=>{
  assert.deepEqual(scheduleSelection({...approved,role:'cook'},'sheet-pyatigorsk',places),{area:'bar',branch:'pyatigorsk'});
  assert.deepEqual(scheduleSelection({...approved,role:'cook'},'bar:essentuki',places),{area:'bar',branch:'essentuki'});
  assert.deepEqual(scheduleSelection({...approved,role:'barista'},'sheet-kitchen',places),{area:'kitchen',branch:'all'});
  const viewer={...approved,profile:{area:'bar',lead:true}};
  const cases=[['sheet-pyatigorsk','bar','pyatigorsk'],['sheet-essentuki','bar','essentuki'],['sheet-kitchen','kitchen','all'],
    ['kirova','bar','kirova'],['yam','bar','yam'],['local','bar','essentuki']];
  for(const [oldId,area,branch] of cases){
    assert.deepEqual(scheduleSelection(viewer,oldId,places,'essentuki'),{area,branch});
    assert.deepEqual(scheduleSelection(viewer,scheduleRoute(area,branch),places),{area,branch});
  }
  assert.deepEqual(scheduleSelection(viewer,'kitchen:internal:prep-kitchen',places),{area:'kitchen',branch:'internal:prep-kitchen'});
  assert.deepEqual(scheduleSelection(viewer,'bar:internal:prep-kitchen',places),{area:'bar',branch:'all'});
});

test('published grid keeps literal codes and does not merge unrelated venues, departments or dates',()=>{
  const day='2026-11-24',dates=[day,'2026-11-25'],mark={day,branch:'kirova',area:'kitchen',name:'Анна',code:'0,5'};
  const rows=[mark,{...mark,day:dates[1],code:'0,5у'},{...mark,name:'Борис',day:dates[1],code:'1'},{...mark,branch:'yam',code:'wrong branch'},
    {...mark,area:'bar',code:'wrong dept'},{...mark,day:'2026-11-26',code:'out of range'}];
  const result=publishedPeople(rows,'kirova','kitchen',dates);
  assert.deepEqual(result.map(([name])=>name),['Анна','Борис']);
  assert.deepEqual([...result[0][1]],[[day,'0,5'],[dates[1],'0,5у']]);
  assert.deepEqual([...result[1][1]],[[dates[1],'1']]);
});

test('two same-named rows in the kitchen sheet with an unconfirmed venue remain distinct',()=>{
  const day='2026-11-24',base={day,branch:'kitchen_unassigned',area:'kitchen',name:'Участник А'};
  const people=publishedPeople([{...base,line:34,code:'1'},{...base,line:45,code:'0,5'}],base.branch,base.area,[day]);
  assert.deepEqual(people.map(([name,cells,line])=>[name,cells.get(day),line]),[['Участник А','1',34],['Участник А','0,5',45]]);
});
