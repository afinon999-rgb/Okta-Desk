import {dayDelta,shifts,validDay} from './shared.js';

export const shiftCapacity=4;
export const unpaidMorningHalfCode='0.5УНЕОПЛ';
export const unpaidShiftLabel='Не оплачивается';
export const isUnpaidMorningHalf=code=>typeof code==='string'&&code.toUpperCase().replace(',','.')===unpaidMorningHalfCode;
const kitchenDurations=[{id:'full',label:'Целая смена',end:'21:00'},{id:'half',label:'Полсмены'}];
export const scheduleSlots=area=>area==='kitchen'?kitchenDurations:area==='bar'?shifts:[];
export const isKitchenDuration=shift=>shift==='full'||shift==='half';
// A half day has no agreed time window, so another assignment that day cannot be guaranteed free.
export const scheduleOverlaps=(shift,other)=>shift===other||isKitchenDuration(shift)||isKitchenDuration(other);

export function weekDates(day){
  const weekday=(new Date(day+'T12:00:00Z').getUTCDay()+1)%7;
  return Array.from({length:7},(_,index)=>dayDelta(day,index-weekday)).filter(validDay);
}

// The same person keeps their colour across cafés, weeks and name changes.
export function employeeHue(id){
  let hash=2166136261;
  for(const char of id)hash=Math.imul(hash^char.codePointAt(0),16777619);
  return (hash>>>0)%3600/10;
}
