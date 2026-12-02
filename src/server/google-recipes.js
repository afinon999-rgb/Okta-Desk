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
async function smallJson(response){
  const limit=8*1024*1024;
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
  check(response.ok,response.status===403||response.status===404?
    'Google закрыл доступ. Владельцу нужно дать сервисному аккаунту право читателя этого файла.':
    'Google временно недоступен. Попробуйте позже.',502);
  return smallJson(response);
}
async function readWorkbook(base,sheets,options,fetcher){
  const request=(endpoint,data)=>fetcher(base+endpoint,{...options,method:'POST',
    headers:{...options.headers,'Content-Type':'application/json'},body:JSON.stringify(data)}).then(checkedGoogleData);
  const values=await request('/values:batchGetByDataFilter',{
    dataFilters:sheets.map(sheet=>({gridRange:{sheetId:sheet.id}})),valueRenderOption:'FORMATTED_VALUE',majorDimension:'ROWS'
  });
  const rowsById=new Map();
  for(const match of values.valueRanges||[]){
    const rows=match.valueRange?.values??[];
    check(match.valueRange&&Array.isArray(rows),'Google не вернул данные листа кухни.',502);
    for(const filter of match.dataFilters||[])rowsById.set(filter.gridRange?.sheetId,rows);
  }
  check(sheets.every(s=>rowsById.has(s.id)),'Google вернул не все выбранные листы кухни.',502);
  const fields='sheets(properties(sheetId,title),data(startRow,rowData(values(effectiveFormat(textFormat(bold,fontSize))))))';
  const styles=await request(':getByDataFilter?fields='+encodeURIComponent(fields),{dataFilters:sheets.map(s=>({
    gridRange:{sheetId:s.id,startColumnIndex:0,endColumnIndex:1,endRowIndex:Math.max(rowsById.get(s.id).length,1)}
  }))});
  const byId=new Map((styles.sheets||[]).map(sheet=>[sheet.properties?.sheetId,sheet]));
  const cards=[],currentSheets=[];
  for(const {id} of sheets){
    const sheet=byId.get(id);
    check(typeof sheet?.properties?.title==='string'&&sheet.data?.[0],'Google не вернул оформление листа кухни.',502);
    const updated={id,title:sheet.properties.title};
    currentSheets.push(updated);
    const formats=(sheet.data[0].rowData||[]).map(row=>row.values?.[0]?.effectiveFormat?.textFormat);
    cards.push(...kitchenSheetCards(updated,rowsById.get(id),formats,id===sheets[0].id));
  }
  return {sheets:currentSheets,cards};
}
export async function readGoogleCards(reader,slot,location,fetcher=fetch,sheets){
  const token=await googleToken(reader,fetcher);
  const options={headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(25000)};
  let response;
  if(slot==='kitchen'){
    if(sheets)return readWorkbook('https://sheets.googleapis.com/v4/spreadsheets/'+location.id,sheets,options,fetcher);
    options.method='POST';options.headers['Content-Type']='application/json';
    options.body=JSON.stringify({dataFilters:[{gridRange:{sheetId:location.gid}}],valueRenderOption:'FORMATTED_VALUE',majorDimension:'ROWS'});
    response=await fetcher('https://sheets.googleapis.com/v4/spreadsheets/'+location.id+'/values:batchGetByDataFilter',options);
  }else{
    const url=new URL('https://docs.googleapis.com/v1/documents/'+location.id);
    url.searchParams.set('fields','body(content)');
    response=await fetcher(url.href,options);
  }
  const data=await checkedGoogleData(response);
  if(slot==='kitchen'){
    const range=data.valueRanges?.[0]?.valueRange;
    check(range&&Array.isArray(range.values??[]),'Google не вернул выбранный лист.',502);
    return {cards:spreadsheetCards(range.values||[])};
  }
  check(Array.isArray(data.body?.content),'Google не вернул документ.',502);
  return {cards:documentCards(data.body.content)};
}
