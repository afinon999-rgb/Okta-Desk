import {isKitchenDuration,scheduleOverlaps,scheduleSlots,shiftCapacity} from '../schedule-rules.js';

const legacyLabels={first:'Прежняя отметка I',second:'Прежняя отметка II'};
const marks={first:'У',second:'В',full:'1',half:'½'};
export function slotLabel(area,id){
  const slot=scheduleSlots(area).find(item=>item.id===id);
  if(!slot)return {id,label:legacyLabels[id],name:legacyLabels[id],mark:id==='first'?'I':'II',detail:'Длительность не указана',legacy:true};
  if(area==='kitchen')return {...slot,name:slot.label,mark:marks[id],detail:id==='full'?'С утра до '+slot.end:''};
  return {...slot,name:id==='first'?'Утро':'Вечер',mark:marks[id],detail:slot.start+'–'+slot.end};
}
export function weeklySlots(area,days){
  const slots=scheduleSlots(area).map(({id})=>slotLabel(area,id));
  if(area==='kitchen'){
    for(const id of Object.keys(legacyLabels)){
      if(days.some(day=>day[id]?.kitchen?.length))slots.push(slotLabel(area,id));
    }
  }
  return slots;
}
// Kitchen capacity covers distinct people across both durations and any unclassified older marks.
export function rosterSeats(board,entry){
  const elsewhere=new Set();
  if(entry.area==='kitchen'){
    for(const other of board.shifts.filter(row=>row.area==='kitchen'&&row.shift!==entry.shift)){
      for(const {id} of other.members)elsewhere.add(id);
    }
  }
  const original=new Set(entry.members.map(person=>person.id));
  const used=selected=>new Set([...elsewhere,...selected]).size;
  function canAdd(selected,id){
    if(selected.has(id))return true;
    if(entry.legacy)return original.has(id);
    // Allow moving staff already on an oversized legacy day without increasing its headcount.
    if(selected.size>=shiftCapacity)return false;
    if(used(selected)<shiftCapacity||elsewhere.has(id))return true;
    return original.has(id)&&used(original)>shiftCapacity&&[...selected].every(member=>original.has(member)||elsewhere.has(member));
  }
  return {used,canAdd};
}
export function bookingFor(person,board,entry){
  const overlapping=person.busy.filter(other=>scheduleOverlaps(entry.shift,other.shift)&&
    (other.shift!==entry.shift||other.area!==entry.area||other.branch!==board.branch));
  const blocked=overlapping.find(other=>other.branch!==board.branch||other.area!==entry.area||!isKitchenDuration(entry.shift));
  return {blocked,transfer:blocked?[]:overlapping};
}
