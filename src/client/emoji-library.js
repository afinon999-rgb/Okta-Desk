// Loaded only when a person opens the full palette. Emojibase supplies Russian CLDR labels and variants.
import data from 'emojibase-data/ru/compact.json';
export const library=data.filter(row=>Number.isInteger(row.group)&&row.group!==2)
  .sort((a,b)=>a.order-b.order)
  .flatMap(row=>[row,...(row.skins||[])].map(item=>({
    group:row.group,symbol:item.unicode,name:item.label,
    search:[item.unicode,item.label,...(row.tags||[])].join(' ').toLocaleLowerCase('ru').replace(/ё/g,'е')
  })));
