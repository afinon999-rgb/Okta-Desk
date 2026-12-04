import {canDo,roleProfile} from './roles.js';
export const areas = { all: 'Общее', bar: 'Бар', kitchen: 'Кухня', service: 'Хозяйство' };
export const recipeSections = Object.freeze({kitchen:'Кухня',moscow:'Бар · Москва',kmv:'Бар · КМВ'});
export const recipeCardId=(slot,card,index)=>slot==='kitchen'&&Number.isInteger(card.sheetId)&&Number.isInteger(card.row)
  ?'kitchen-'+card.sheetId+'-'+card.row:slot+'-'+index;
const recipeIndexes=new WeakMap();
const searchable=value=>value.toLocaleLowerCase('ru').replaceAll('ё','е');
export function recipeSearchWords(query){
  return searchable(query.trim()).split(/\s+/).filter(Boolean);
}
export function recipeSearchIndex(cards){
  if(!recipeIndexes.has(cards)){
    recipeIndexes.set(cards,cards.map(card=>searchable(card.title)));
  }
  return recipeIndexes.get(cards);
}
export const kinds = { recipe: 'Техкарта', checklist: 'Чек-лист', guide: 'Инструкция', note: 'Заметка' };
export const repeats = { once: 'Однократно', daily: 'Каждый день', weekdays: 'По будням' };
export const areaAudience={all:'Вся команда',bar:'Все сотрудники бара',kitchen:'Все сотрудники кухни',service:'Все сотрудники хозяйства'};
export function taskRecipient(task,members,roles){
  if(task.person_id)return members.find(person=>person.id===task.person_id)?.name||'Назначенный сотрудник';
  if(task.audience==='everyone')return areaAudience[task.area]||'Все сотрудники раздела';
  return roles[task.audience]?.title||'Назначенная роль';
}
export function assigned(task, member) {
  if (task.person_id) return task.person_id === member.id;
  if (task.audience !== 'everyone') return task.audience === member.role;
  const area=roleProfile(member).area;
  return task.area==='all'||area===task.area||member.role==='utility'&&area==='service'&&task.area==='kitchen';
}
export function inScope(task, member) { return assigned(task,member) || canDo(member,'tasks.manage',task.area); }
export function validDay(day) {
  if (typeof day !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(day)) return false;
  const n = new Date(day+'T12:00:00Z');
  return Number.isFinite(+n) && n.toISOString().slice(0,10) === day;
}
export function onDay(task, day) {
  if (day < task.start_date) return false;
  if (task.repeat_mode === 'once') return day === task.start_date;
  if (task.repeat_mode === 'weekdays') return ![0,6].includes(new Date(day+'T12:00:00Z').getUTCDay());
  return true;
}
export const cafeDay = (ms=Date.now()) => new Date(ms+3*3600000).toISOString().slice(0,10);
export const pokerDealerAway = 'Дилер отошел в туалет';
export const cafeTime = (ms=Date.now()) => new Date(ms+3*3600000).toISOString().slice(11,16);
export function dayDelta(day,n) { return new Date(Date.parse(day+'T12:00:00Z')+n*86400000).toISOString().slice(0,10); }
export const taskUnix = (day,time) => Date.parse(day+'T'+time+':00+03:00');
const defaultDayFormat={weekday:'long',day:'numeric',month:'long'};
const dayFormats=new Map();
export function titleDay(day, options=defaultDayFormat) {
  const key=JSON.stringify(options);
  let format=dayFormats.get(key);
  if(!format){
    format=new Intl.DateTimeFormat('ru-RU',{...options,timeZone:'Europe/Moscow'});
    dayFormats.set(key,format);
  }
  const s=format.format(new Date(day+'T12:00:00Z'));
  return s[0].toUpperCase()+s.slice(1);
}
export function plural(n, forms) { const m=Math.abs(n)%100; if(m>=11&&m<=14)return forms[2];return forms[m%10===1?0:m%10>=2&&m%10<=4?1:2]; }

export const shifts=[
  {id:'first',label:'Первая смена',start:'07:00',end:'15:00'},
  {id:'second',label:'Вторая смена',start:'15:00',end:'23:00'}
];
export function shiftForTime(time){
  if(time>='07:00'&&time<'15:00')return shifts[0];
  if(time>='15:00'&&time<='23:00')return shifts[1];
  return null;
}
