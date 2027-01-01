// Read-only, diagnostics.read or support.read, Brew only. Never print raw API errors or responses.
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {validSectionEvent,sampleCounts} from '../src/section-codes.js';

export function renderSummary(data,html=''){
  if(!Array.isArray(data?.items)||data.items.length>200||typeof data.truncated!=='boolean')throw Error();
  const version=html.match(/<meta name="okta-desk-build" content="([a-f0-9]{64})"/)?.[1];
  const manifest=id=>JSON.parse(html.match(new RegExp('id="'+id+'">([^<]+)'))?.[1]||'null');
  const files=version?[...manifest('desk-lazy-modules'),...manifest('desk-lazy-bytes').styles]:[];
  const result=['Время UTC | Случай | Сборка | Раздел | Этап | Причина | HTTP | Секунды | Сеть | Клиент | Повтор | Файл | Количество'];
  for(const {at,incident,build,area,stage,cause,status,seconds,link,surface,attempt,file,hits,line,column,from,offlineDuring,readDuring} of data.items){
    const extra=from!==undefined||offlineDuring!==undefined||readDuring!==undefined;
    if(extra&&(line!==undefined||column!==undefined))throw Error();
    if(typeof incident!=='string'||!/^[a-f0-9]{16}$/.test(incident)||!Number.isSafeInteger(at)||at<1||at>4e12||at%300000||!Number.isSafeInteger(hits)||hits<1||
      typeof build!=='string'||!/^([a-f0-9]{64}|other)$/.test(build)||
      !validSectionEvent([area,stage,cause,status,seconds,link,surface,attempt,file,...(extra?[from,offlineDuring,readDuring]:line==null&&column==null?[]:[line,column])]))throw Error();
    const asset=build===version&&files[file];
    const label=typeof asset==='string'&&/^\/assets\/[\w-]+-[A-Z0-9]{8}\.(js|css)$/.test(asset)?asset.slice(8):file;
    result.push([new Date(at).toISOString().slice(0,16),incident,build,area,stage,cause,status,
      seconds,extra?from+' → '+link+(offlineDuring?' / сигнал offline':'')+(readDuring?' / параллельный ответ':''):link,
      surface,attempt,line?label+'@'+line+':'+column:label,hits].join(' | '));
  }
  if(!data.items.length)result.push('Нет полученных событий за период.');
  if(data.items.length){
    const c=sampleCounts(data.items);
    result.push('Событий '+data.items.length+' · тайм-ауты '+c.timeout+' · долгие загрузки '+c.slow+
      ' · HTTP 5xx '+c.unavailable+' · мобильная сеть '+c.cellular+' · сеть неизвестна '+c.unknown);
  }
  if(data.truncated)result.push('Показаны только последние 200 записей.');
  return result.join('\n');
}
async function main(){
  const token=process.env.OKTA_SUPPORT_BREW_TOKEN||process.env.OKTA_SUPPORT_TOKEN_BREW;
  if(!token){console.error('Не подключён доступ поддержки Окта-Брю (OKTA_SUPPORT_BREW_TOKEN).');return 1;}
  try{
    const response=await fetch('https://desk.oktabrew.ru/api/assistant/run',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{'X-Okta-Token':token,'Content-Type':'application/json'},
      body:JSON.stringify({tool:'support_diagnostics',arguments:{}})
    });
    if(!response.ok){console.error('HTTP '+response.status);return 1;}
    const html=await readFile(new URL('../dist/client/index.html',import.meta.url),'utf8').catch(()=>'');
    console.log(renderSummary(await response.json(),html));
    return 0;
  }catch{console.error('Не получена проверенная техническая сводка.');return 1;}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)process.exitCode=await main();
