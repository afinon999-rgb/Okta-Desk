export const normalizeChatSearch=value=>String(value||'').normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/ё/g,'е').trim();
export function chatSearchFragment(body,query){
  const text=String(body||'').replace(/\s+/gu,' ').trim(),match=normalizeChatSearch(text).indexOf(normalizeChatSearch(query));
  const start=Math.max(0,match-45);return (start?'…':'')+text.slice(start,start+180)+(text.length>start+180?'…':'');
}
