import {check} from './common.js';
import {validRecipeAnchor} from '../recipe-source.js';

export const recipeSlots=['moscow','kmv','kitchen'];
const invalid=()=>check(false,'Проверьте ссылку на документ или на выбранный лист Google.');
export function sourceLocation(slot,link){
  let url;
  try{url=new URL(link);}catch{invalid();}
  const type=slot==='kitchen'?'spreadsheets':'document';
  const match=new RegExp('^/'+type+'/d/([A-Za-z0-9_-]{12,180})(?:/(?:edit|view|preview))?/?$').exec(url.pathname);
  if(!recipeSlots.includes(slot)||url.origin!=='https://docs.google.com'||url.username||url.password||!match)invalid();
  const base='https://docs.google.com/'+type+'/d/'+match[1]+'/edit';
  if(slot!=='kitchen')return {id:match[1],url:base};
  const gid=url.searchParams.get('gid')??new URLSearchParams(url.hash.slice(1)).get('gid');
  if(!/^\d{1,10}$/.test(gid??'')||Number(gid)>2147483647)invalid();
  return {id:match[1],gid:Number(gid),url:base+'?gid='+Number(gid)+'#gid='+Number(gid)};
}

export function documentCards(elements){
  const cards=[];
  let section='',sectionAnchor,card=null;
  function paragraph(text,style,headingId){
    if(!text.trim())return;
    const anchor=validRecipeAnchor('document',headingId)?headingId:undefined;
    if(style==='HEADING_1'){section=text.trim();sectionAnchor=anchor;card=null;return;}
    if(style==='HEADING_2'){card={section,title:text.trim(),lines:[],...(anchor&&{anchor})};cards.push(card);return;}
    if(!card){card={section,title:section||'Введение',lines:[],...(sectionAnchor&&{anchor:sectionAnchor})};cards.push(card);}
    card.lines.push(text);
  }
  for(const entry of elements){
    const p=entry.paragraph;
    if(p){
      const text=(p.elements||[]).map(el=>el.textRun?.content??'').join('').replace(/\n$/,'');
      paragraph(text,p.paragraphStyle?.namedStyleType,p.paragraphStyle?.headingId);
    }else if(entry.table){
      for(const row of entry.table.tableRows||[]){
        const cells=(row.tableCells||[]).map(cell=>(cell.content||[]).map(line=>(line.paragraph?.elements||[]).map(el=>el.textRun?.content??'').join('').trimEnd()).join('\n'));
        paragraph(cells.join(' · '));
      }
    }
  }
  return cards;
}

export function spreadsheetCards(rows){
  const cards=[];
  let current=null;
  for(const [index,raw] of rows.entries()){
    const cells=raw.map(x=>String(x??'').trim());
    if(!cells.some(Boolean))continue;
    if(cells[0]&&cells.slice(1).some(Boolean)){
      current={section:'',title:cells[0],lines:cells.slice(1).filter(Boolean),anchor:index+1};
      cards.push(current);
    }else{
      if(!current){current={section:'',title:'Примечания',lines:[],anchor:index+1};cards.push(current);}
      current.lines.push(cells.filter(Boolean).join(' · '));
    }
  }
  return cards;
}

// The workbook's first column distinguishes recipe titles from ingredients by
// typography. Method and yield can span several rows alongside the ingredients.
export function kitchenSheetCards(sheet, rows, formats,primary=false){
  const cards=[];
  let section=sheet.title,current=null;
  for(const [index, raw] of rows.entries()){
    const cells=raw.map(value=>String(value??'').trim()),title=cells[0]||'';
    const rest=cells.slice(1).filter(Boolean);
    if(!title&&!rest.length)continue;
    const format=formats[index]||{};
    const label=/^(?:тарелка|посуда|ремарки|подача|украшение|храним|(?:можно\s+)?хранить|хранение|делаем по факту|выход|на\s+\d+)(?:\s|:|$)/iu.test(title);
    if(title&&!label&&format.bold&&format.fontSize>=24&&(!rest.length||rest.every(x=>/^выход\s*:?$/iu.test(x)))){
      section=sheet.title+' · '+title;
      current=null;
      continue;
    }
    const repeatedHeading=title&&rest[0]?.replace(/:\s*$/u,'').trim().toLocaleLowerCase('ru')===title.toLocaleLowerCase('ru');
    if(title&&!label&&(format.bold||repeatedHeading||(!current&&rest.length))){
      current={sheetId:sheet.id,row:index+1,section,title,lines:rest};
      cards.push(current);
    }else{
      if(!current){
        current={sheetId:sheet.id,row:index+1,section,title:section,lines:[]};
        cards.push(current);
      }
      current.lines.push(...cells.filter(Boolean));
    }
  }
  if(primary&&cards.length){
    let active=0,legacyIndex=0;
    for(const [index,row] of rows.entries()){
      const cells=row.map(value=>String(value??'').trim());
      if(!cells.some(Boolean))continue;
      if(legacyIndex===0||(cells[0]&&cells.slice(1).some(Boolean))){
        while(cards[active+1]?.row<=index+1)active++;
        (cards[active].legacy??=[]).push(legacyIndex++);
      }
    }
  }
  return cards;
}

export function kitchenSheets(input,gid){
  if(input===undefined)return undefined;
  check(Array.isArray(input)&&input.length>0&&input.length<=32&&input[0]?.id===gid,'Проверьте выбранные листы кухни.');
  const seen=new Set();
  return input.map(sheet=>{
    check(sheet&&Number.isInteger(sheet.id)&&sheet.id>=0&&sheet.id<=2147483647&&!seen.has(sheet.id)&&
      typeof sheet.title==='string'&&sheet.title.trim()&&sheet.title.length<=100,'Проверьте название и номер листа кухни.');
    seen.add(sheet.id);
    return {id:sheet.id,title:sheet.title.trim()};
  });
}

const scopes='https://www.googleapis.com/auth/documents.readonly https://www.googleapis.com/auth/spreadsheets.readonly';
const tokenUrl='https://oauth2.googleapis.com/token';
const encode64=bytes=>btoa(Array.from(bytes,x=>String.fromCharCode(x)).join('')).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const encodeJson=value=>encode64(new TextEncoder().encode(JSON.stringify(value)));
export async function readerKey(input){
  check(input?.type==='service_account'&&typeof input.client_email==='string'&&input.client_email.length<=254&&
    /^[a-z0-9._-]+@[a-z0-9.-]+\.gserviceaccount\.com$/i.test(input.client_email)&&
    typeof input.private_key==='string'&&input.private_key.length<10000,'Выберите JSON-ключ сервисного аккаунта Google.');
  const pem=/^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/.exec(input.private_key);
  check(pem,'Проверьте формат ключа Google.');
  try{
    const der=Uint8Array.from(atob(pem[1].replace(/\s+/g,'')),c=>c.charCodeAt(0));
    return await crypto.subtle.importKey('pkcs8',der,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  }catch{check(false,'Не удалось прочитать ключ Google.');}
}
async function googleToken(reader,fetcher){
  const key=await readerKey(reader),iat=Math.floor(Date.now()/1000);
  const claims=encodeJson({alg:'RS256',typ:'JWT'})+'.'+encodeJson({iss:reader.client_email,scope:scopes,aud:tokenUrl,iat,exp:iat+900});
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(claims));
  const result=await fetcher(tokenUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:claims+'.'+encode64(new Uint8Array(signature))})});
  check(result.ok,'Google не принял ключ чтения. Владельцу нужно проверить подключение.',502);
  const data=await result.json();
  check(typeof data.access_token==='string'&&data.access_token.length>0,'Google не подтвердил доступ.',502);
  return data.access_token;
}
async function smallJson(response,limit=8*1024*1024){
  check(response.body&&Number(response.headers.get('Content-Length')||0)<=limit,'Источник превышает доступный объём.',502);
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let length=0,text='';
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      length+=value.byteLength;
      if(length>limit){await reader.cancel();check(false,'Источник превышает доступный объём.',502);}
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }finally{reader.releaseLock();}
}
async function checkedGoogleData(response){
  if(response.ok)return smallJson(response);
  if(response.status===403||response.status===429){
    const problem=await smallJson(response,65536).catch(()=>null);
    const error=problem?.error;
    const reasons=new Set([...(Array.isArray(error?.details)?error.details:[]),
      ...(Array.isArray(error?.errors)?error.errors:[])].map(item=>item?.reason));
    if(response.status===429||['RATE_LIMIT_EXCEEDED','QUOTA_EXCEEDED','rateLimitExceeded','userRateLimitExceeded'].some(r=>reasons.has(r))){
      check(false,'Google временно ограничил число запросов. Попробуйте обновить позже.',503);
    }
    if(reasons.has('SERVICE_DISABLED')||reasons.has('accessNotConfigured')){
      check(false,'В проекте аккаунта чтения отключён API этого источника Google. Обратитесь к владельцу.',502);
    }
    if(reasons.has('ACCESS_TOKEN_SCOPE_INSUFFICIENT')||reasons.has('insufficientPermissions')){
      check(false,'Google отклонил запрос приложения с правами чтения. Сообщите в техническую поддержку.',502);
    }
    check(false,'Google отклонил доступ к файлу. Владельцу нужно проверить доступ аккаунта чтения в Google.',502);
  }
  if(response.status===404)check(false,'Файл не найден или недоступен аккаунту чтения. Проверьте источник в Google.',502);
  check(false,'Google временно недоступен. Попробуйте позже.',502);
}

const quoteSheet=title=>"'"+title.replaceAll("'","''")+"'";
function rangeTitle(range){
  const separator=typeof range==='string'?range.lastIndexOf('!'):-1;
  if(separator<1)return null;
  const title=range.slice(0,separator);
  return title.startsWith("'")&&title.endsWith("'")?title.slice(1,-1).replaceAll("''","'"):title;
}

async function readWorkbook(location,sheets,options,fetcher){
  const base='https://sheets.googleapis.com/v4/spreadsheets/'+location.id;
  function get(path,params,ranges=[]){
    const url=new URL(base+path);
    url.search=new URLSearchParams(params).toString();
    for(const range of ranges)url.searchParams.append('ranges',range);
    return fetcher(url.href,{...options,method:'GET'}).then(checkedGoogleData);
  }
  const metadata=await get('',{fields:'sheets(properties(sheetId,title))'});
  const byId=new Map((metadata.sheets||[]).map(({properties:p})=>[p?.sheetId,p?.title]));
  const selected=(sheets||[{id:location.gid}]).map(({id})=>{
    const title=byId.get(id);
    check(typeof title==='string'&&title.length,'Выбранная вкладка кухни больше не найдена в таблице.',502);
    return {id,title};
  });
  const cards=[];
  // Six full-length UTF-8 tab names fit in one GET even after URL encoding.
  for(let start=0;start<selected.length;start+=6){
    const batch=selected.slice(start,start+6);
    const values=await get('/values:batchGet',{valueRenderOption:'FORMATTED_VALUE',majorDimension:'ROWS'},batch.map(s=>quoteSheet(s.title)));
    const rowsByTitle=new Map();
    for(const item of values.valueRanges||[]){
      const title=rangeTitle(item.range),rows=item.values??[];
      check(batch.some(s=>s.title===title)&&!rowsByTitle.has(title)&&Array.isArray(rows)&&rows.every(Array.isArray),
        'Google вернул неожиданный диапазон кухни.',502);
      rowsByTitle.set(title,rows);
    }
    check(rowsByTitle.size===batch.length,'Google вернул не все выбранные листы кухни.',502);
    // Bind A1 results back to immutable sheet IDs and check titles and column A before saving.
    const ranges=batch.map(s=>quoteSheet(s.title)+'!A1:A'+Math.max(1,rowsByTitle.get(s.title).length));
    const fields='sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(formattedValue,effectiveFormat(textFormat(bold,fontSize))))))';
    const styles=await get('',{fields},ranges);
    const tabs=new Map((styles.sheets||[]).map(s=>[s.properties?.sheetId,s]));
    for(const sheet of batch){
      const tab=tabs.get(sheet.id),grid=tab?.data?.[0],rows=rowsByTitle.get(sheet.title);
      check(tab?.properties?.title===sheet.title&&grid&&(grid.startRow??0)===0&&(grid.startColumn??0)===0,
        'Выбранные вкладки кухни изменились во время чтения. Нажмите обновить ещё раз.',502);
      const first=(grid.rowData||[]).map(row=>row.values?.[0]);
      check(rows.every((row,i)=>typeof row[0]!=='string'||row[0]===(first[i]?.formattedValue??'')),
        'Строки кухни изменились во время чтения. Нажмите обновить ещё раз.',502);
      if(sheets)cards.push(...kitchenSheetCards(sheet,rows,first.map(c=>c?.effectiveFormat?.textFormat),sheet.id===selected[0].id));
      else cards.push(...spreadsheetCards(rows));
    }
  }
  return sheets?{sheets:selected,cards}:{cards};
}
export async function readGoogleCards(reader,slot,location,fetcher=fetch,sheets){
  const token=await googleToken(reader,fetcher);
  const options={headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(25000)};
  if(slot==='kitchen')return readWorkbook(location,sheets,options,fetcher);
  const url=new URL('https://docs.googleapis.com/v1/documents/'+location.id);
  url.searchParams.set('fields','body(content)');
  const data=await checkedGoogleData(await fetcher(url.href,options));
  check(Array.isArray(data.body?.content),'Google не вернул документ.',502);
  return {cards:documentCards(data.body.content)};
}
