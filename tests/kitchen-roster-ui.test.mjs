import test from 'node:test';
import assert from 'node:assert/strict';
import {bookingFor,rosterSeats,slotLabel,weeklySlots} from '../src/client/roster-slots.js';

const members=(...names)=>names.map(id=>({id,name:id}));
const row=(shift,...names)=>({shift,area:'kitchen',members:members(...names)});
test('kitchen displays durations, keeps legacy marks only when a date has them, and preserves both timed bar shifts',()=>{
  const days=[{first:{kitchen:[],bar:[]},second:{kitchen:[],bar:[]}}];
  assert.deepEqual(weeklySlots('kitchen',days).map(({name,mark,detail})=>[name,mark,detail]),[
    ['Целая смена','1','С утра до 21:00'],['Полсмены','½','']]);
  days[0].first.kitchen=members('cook');
  assert.deepEqual(weeklySlots('kitchen',days).map(s=>s.id),['full','half','first']);
  assert.equal(slotLabel('kitchen','first').legacy,true);
  assert.deepEqual(weeklySlots('bar',days).map(({mark,detail})=>[mark,detail]),[['У','07:00–15:00'],['В','15:00–23:00']]);
});
test('capacity counts unique daily kitchen staff, allows duration changes at capacity and only removals for a legacy roster',()=>{
  const full=row('full','Ada'),half=row('half','Boris','Cara'),old={...row('second','Dina'),legacy:true};
  const seats=rosterSeats({shifts:[full,half,old]},full),selected=new Set(['Ada']);
  assert.equal(seats.used(selected),4);assert.equal(seats.canAdd(selected,'Extra'),false);
  assert(seats.canAdd(selected,'Boris'));assert(seats.canAdd(selected,'Dina'));
  selected.delete('Ada');assert(seats.canAdd(selected,'Extra'));selected.add('Extra');assert(!seats.canAdd(selected,'Ada'));
  const historic=rosterSeats({shifts:[full,half,old]},old);
  assert(historic.canAdd(new Set(),'Dina'));assert(!historic.canAdd(new Set(),'Boris'));
  const senior=row('first','Dina','Extra');
  const oversized=rosterSeats({shifts:[full,half,senior]},full);
  assert.equal(oversized.used(new Set(['Ada'])),5);
  assert(oversized.canAdd(new Set(['Ada']),'Dina'));assert(!oversized.canAdd(new Set(['Ada']),'NewHire'));
});
test('same-location kitchen bookings can be explicitly moved while bar or other venue reservations block a new duration',()=>{
  const board={branch:'A'},full=row('full');
  const other=(area,shift,branch='A')=>({branch,area,shift});
  const own=other('kitchen','full'),old=other('kitchen','second'),half=other('kitchen','half'),bar=other('bar','second'),away=other('kitchen','first','B');
  assert.deepEqual(bookingFor({busy:[own,old,half]},board,full),{blocked:undefined,transfer:[old,half]});
  for(const clash of [bar,away])assert.deepEqual(bookingFor({busy:[own,old,clash]},board,full),{blocked:clash,transfer:[]});
  assert.equal(bookingFor({busy:[bar]},board,{area:'bar',shift:'first'}).blocked,undefined);
  assert.equal(bookingFor({busy:[own]},board,{area:'bar',shift:'first'}).blocked,own);
});
