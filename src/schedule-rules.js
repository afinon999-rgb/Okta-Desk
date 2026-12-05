import {dayDelta,shifts,validDay} from './shared.js';

export const shiftCapacity=4;
export const rosterHistoryDays=14;
export const centeredRosterPeriods={around:rosterHistoryDays,'around-week':7};
export const unpaidMorningHalfCode='0.5УНЕОПЛ';
export const unpaidFullCode='1НЕОПЛ';
// Only spacing around the agreed unpaid shift tokens may vary in the source workbook.
export function compactUnpaidKitchenCode(mark){
  if(typeof mark!=='string'||mark.length>32)return mark;
  return mark.replace(/^[ \u00a0\u202f]*(0[.,]5[ \u00a0\u202f]*у|1)[ \u00a0\u202f]*(неопл)[ \u00a0\u202f]*$/iu,
    (_,shift,unpaid)=>shift.replace(/[ \u00a0\u202f]+/g,'')+unpaid);
}
export const isUnpaidKitchenShift=code=>isUnpaidMorningHalf(code)||String(code).toUpperCase()===unpaidFullCode;
export const unpaidShiftLabel='Не оплачивается';
export const isUnpaidMorningHalf=code=>typeof code==='string'&&code.toUpperCase().replace(',','.')===unpaidMorningHalfCode;
const kitchenHours={[unpaidFullCode]:'07:00–21:00','1':'07:00–21:00','1.0':'07:00–21:00','0.5У':'07:00–14:00','0.5В':'14:00–21:00','0.5':'09:00–16:00',[unpaidMorningHalfCode]:'07:00–14:00'};
export function kitchenShiftHours(code){
  return kitchenHours[String(code).toUpperCase().replace(',','.')]||'';
}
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

export const rosterReviewLabels={missing_color:'Не указан цвет точки',unmapped_color:'Неизвестный цвет точки',mixed_color:'Несколько цветов в отметке',
  conflicting_location:'Цвет и обозначение точки расходятся',unrecognized_mark:'Неизвестное обозначение смены',
  unsupported_employee:'Проверьте имя сотрудника',ambiguous_employee:'Совпадают имена сотрудников',duplicate_slot:'Две записи на одну смену'};
