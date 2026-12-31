import {ApiError,check,sha256} from './common.js';
import {cafeDay,validDay} from '../shared.js';
import {readBoundedJSON} from './owner-ai.js';

// Service sessions are scoped to one saved revision. Never put tokens in the
// client, persistent caches, job history or error messages.
const sessions=new Map(),traffic=new Map();
const bad='Saby вернул неполные данные. Отчёт не сформирован.';
const limit='Слишком много запросов к Saby. Повторите через минуту.';
const valid=value=>check(value,bad,502);
const isId=n=>Number.isSafeInteger(n)&&n>0;
const title=name=>typeof name==='string'?name.trim().slice(0,160):'';
export function forgetPresto(revision){sessions.delete(revision);}

function throttle(key){
  const cutoff=Date.now()-60000;
  for(const [k,q] of traffic)if(q.at(-1)<=cutoff)traffic.delete(k);
  const recent=(traffic.get(key)||[]).filter(t=>t>cutoff);
  check(recent.length<48,limit,429);
  traffic.set(key,[...recent,Date.now()]);
}

async function request(url,options,auth=false,meta){
  try{
    const response=await fetch(url,{...options,redirect:'error',credentials:'omit',cache:'no-store'});
    if(!response.ok){
      await response.body?.cancel().catch(()=>{});
      check(response.status!==429,limit,429);
      if(!auth&&response.status===401)return null;
      if(auth&&[400,401,403].includes(response.status))throw new ApiError(422,'Saby не принял подключение. Проверьте ID и защищённый ключ.');
      if([400,403,404].includes(response.status))throw new ApiError(422,'Saby отклонил запрос. Проверьте доступ к этому методу API и настройки точки.');
      throw Error();
    }
    if(meta){
      const etag=response.headers.get('etag');
      if(etag&&/^"[!-~]{1,256}"$/.test(etag))meta.etag=etag;
    }
    const value=await readBoundedJSON(response,auth?32768:8*1024*1024);
    valid(value&&typeof value==='object'&&!value.error&&!value.errors?.length);
    return value;
  }catch(e){
    if(e instanceof ApiError)throw e;
    throw new ApiError(502,'Нет ответа от Saby. Попробуйте ещё раз.');
  }
}
async function authorize(credentials,key){
  throttle(key);
  const data=await request('https://online.saby.ru/oauth/service/',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials),signal:AbortSignal.timeout(9000)
  },true);
  const token=data.access_token||data.token;
  check(typeof token==='string'&&/^[!-~]{1,8192}$/.test(token),'Не удалось авторизоваться в Saby. Проверьте параметры подключения.',422);
  return token;
}

export async function prestoService(credentials,revision){
  const key=await sha256(credentials.app_client_id),signal=AbortSignal.timeout(25000);
  async function get(path,params,meta){
    for(let attempt=0;attempt<2;attempt++){
      signal.throwIfAborted();
      const session=sessions.get(revision)||authorize(credentials,key);
      sessions.set(revision,session);
      let token;
      try{token=await session;}
      catch(e){if(sessions.get(revision)===session)sessions.delete(revision);throw e;}
      throttle(key);
      const data=await request('https://api.sbis.ru/retail/'+path+(params?'?'+new URLSearchParams(params):''),{
        method:'GET',headers:{'X-SBISAccessToken':token},signal
      },false,meta);
      if(data)return data;
      if(sessions.get(revision)===session)sessions.delete(revision);
    }
    throw new ApiError(422,'Saby отклонил авторизацию. Проверьте подключение.');
  };
  get.edo=async(method,params)=>{
    valid(['СБИС.СписокДокументов','СБИС.ПрочитатьДокумент'].includes(method));
    const token=await sessions.get(revision);
    check(token,'Проверьте подключение заново.',409);
    throttle(key);
    const data=await request('https://online.sbis.ru/service/?srv=1',{
      method:'POST',headers:{'X-SBISAccessToken':token,'Content-Type':'application/json'},signal,
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})
    });
    check(data?.result,'Нет доступа к входящим документам. Проверьте права ЭДО.',422);
    return data.result;
  };
  get.invoiceXml=async link=>{
    // Only signed download links supplied by ReadDocument. Do not forward
    // the service token, cookies, or follow a redirect to any file host.
    valid(typeof link==='string'&&link.length<=8192);
    const url=new URL(link);
    valid(!url.username&&!url.password&&['https://online.sbis.ru','https://online.saby.ru'].includes(url.origin));
    throttle(key);
    const res=await fetch(url.href,{method:'GET',credentials:'omit',cache:'no-store',redirect:'error',signal});
    const max=2*1024*1024;
    if(!res.ok||Number(res.headers.get('content-length'))>max){
      await res.body?.cancel().catch(()=>{});
      throw new ApiError(502,bad);
    }
    const reader=res.body.getReader(),chunks=[];
    let size=0;
    try{
      while(true){
        const {value,done}=await reader.read();
        if(done)break;
        size+=value.length;
        valid(size<=max);chunks.push(value);
      }
    }finally{await reader.cancel().catch(()=>{});}
    const bytes=new Uint8Array(size);
    let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const header=new TextDecoder().decode(bytes.subarray(0,200));
    const encoding=header.match(/^\s*<\?xml\s+[^>]*encoding\s*=\s*['"]([^'"]+)['"]/i)?.[1]||'utf-8';
    valid(/^(?:windows-1251|utf-8)$/i.test(encoding));
    return new TextDecoder(encoding,{fatal:true}).decode(bytes);
  };
  get.updateDelivery=async(id,order,etag)=>{
    const token=await sessions.get(revision);
    check(token,'Проверьте подключение заново.',409);
    throttle(key);
    const response=await fetch('https://api.sbis.ru/retail/order/'+id+'/update',{
      method:'PUT',credentials:'omit',cache:'no-store',redirect:'error',signal,
      headers:{'X-SBISAccessToken':token,'Content-Type':'application/json',...etag&&{'If-Match':etag}},body:JSON.stringify(order)
    });
    await response.body?.cancel().catch(()=>{});
    check(response.ok,'Изменение не подтверждено.',502);
  };
  return get;
}

function more(value,rows,size){
  valid(Array.isArray(rows)&&rows.length<=size);
  const flag=typeof value.outcome==='boolean'?value.outcome:value.outcome?.hasMore;
  if(value.outcome!=null)valid(typeof flag==='boolean');
  if(flag)valid(rows.length);
  return flag??rows.length===size;
}
export async function salePoints(get){
  const list=new Map();
  for(let page=0;page<10;page++){
    const data=await get('point/list',{withPrices:true,pageSize:500,page});
    const next=more(data,data.salesPoints,500);
    for(const p of data.salesPoints){
      valid(isId(p?.id)&&!list.has(p.id));
      const prices=Array.isArray(p.prices)?[...new Set(p.prices.filter(isId))]:[];
      list.set(p.id,{id:p.id,name:[title(p.locality),title(p.name)].filter(Boolean).join(' · ')||'Точка №'+p.id,prices});
    }
    if(!next){
      check(list.size,'Saby не вернул точек продаж. Проверьте их публикацию и права подключения.',422);
      return [...list.values()];
    }
  }
  throw new ApiError(502,bad);
}

function amount(price){
  valid(typeof price==='number'&&Number.isFinite(price));
  const n=Math.round(price*100);
  valid(Number.isSafeInteger(n)&&Math.abs(price*100-n)<0.00001);
  return n;
}
export async function sales(get,pointId,day){
  check(validDay(day)&&day<=cafeDay(),'Выберите прошедший день или сегодня.');
  const receipts=new Map(),entities=new Map(),companyIds=new Map();
  let duplicates=0;
  for(let page=0;page<40;page++){
    const data=await get('order/list',{pointId,fromDateTime:day+' 00:00:00',toDateTime:day+' 23:59:59',pageSize:100,page});
    const next=more(data,data.orders,100);
    const before=receipts.size;
    for(const o of data.orders){
      valid(typeof o?.Key==='string'&&o.Key.trim()&&typeof o.Deleted==='boolean'&&typeof o.Return==='boolean');
      const value=o.Deleted?0:amount(o.TotalPrice);
      valid(o.Return||value>=0);
      const entity=typeof o.CompanyINN==='string'?o.CompanyINN.trim():'';
      valid(o.Deleted||entity);
      if(entity&&isId(o.Company)){
        valid(!companyIds.has(entity)||companyIds.get(entity)===o.Company);
        companyIds.set(entity,o.Company);
      }
      const stamp=JSON.stringify([entity,o.Return,o.Deleted,value]);
      if(receipts.has(o.Key)){
        valid(stamp===receipts.get(o.Key));
        duplicates++;continue;
      }
      receipts.set(o.Key,stamp);
      if(!entities.has(entity))entities.set(entity,{count:0,gross:0,refunds:0,returned:0,deleted:0,net:0});
      const group=entities.get(entity);
      if(o.Deleted){group.deleted++;continue;}
      if(o.Return){group.refunds++;group.returned+=Math.abs(value);}
      else{group.count++;group.gross+=value;}
      valid(Number.isSafeInteger(group.gross)&&Number.isSafeInteger(group.returned));
      group.net=group.gross-group.returned;
    }
    if(!next){
      const groups=[];
      for(const [entity,group] of entities){
        if(entities.size>1){
          // Never send tax identifiers or legal names to the browser.
          group.label=!entity?'Без организации':companyIds.has(entity)?'Организация №'+companyIds.get(entity)
            :'Организация · '+(await sha256('presto-company/'+entity)).slice(0,8).toUpperCase();
        }
        groups.push(group);
      }
      return {day,groups,duplicates};
    }
    valid(receipts.size>before);
  }
  throw new ApiError(502,'За день слишком много записей. Сверьте полный отчёт в Presto.');
}

export async function prestoReport(get,b,points){
  const point=points.find(p=>p.id===b.pointId);
  check(point,'Точка недоступна в этом кабинете. Обновите список.',409);
  const pointId=point.id;
  if(b.action==='sales')return sales(get,pointId,b.day);
  if(b.action==='findPrice'){
    const {priceListId,query}=b;
    check(point.prices.includes(priceListId),'Прайс недоступен для этой точки. Обновите список.',409);
    check(typeof query==='string'&&query.trim()&&query.length<=120,'Уточните название.');
    const data=await get('v2/nomenclature/list',{pointId,priceListId,searchString:query.trim(),page:0,pageSize:25});
    const partial=more(data,data.nomenclatures,25);
    const items=data.nomenclatures.filter(n=>!n?.isParent&&n?.published!==false).map(n=>{
      valid(title(n?.name)&&isId(n.id));
      return {id:n.id,name:title(n.name),code:title(n.nomNumber),unit:title(n.unit),price:n.cost==null?null:amount(n.cost)};
    });
    return {items,partial,shared:points.filter(p=>p.prices.includes(priceListId)).map(p=>({id:p.id,name:p.name}))};
  }
  const menu=b.action==='menu';
  check(menu||b.action==='stop','Выберите отчёт.');
  check(Number.isSafeInteger(b.page)&&b.page>=0&&b.page<10000,'Проверьте страницу.');
  const params={pointId,page:b.page,pageSize:25};
  if(menu){
    check(point.prices.includes(b.priceListId),'Прайс недоступен для этой точки. Обновите список.',409);
    Object.assign(params,{priceListId:b.priceListId,withBalance:true});
    // Page-based catalog access stops at 1000 entries. Continue by the
    // last hierarchical ID, keeping the preceding cursors for Back.
    if(b.page>=40){
      check(isId(b.position),'Откройте прайс-лист с начала.');
      delete params.page;
      Object.assign(params,{order:'after',position:b.position});
    }
  }
  const data=await get(menu?'v2/nomenclature/list':'nomenclature/stop-list',params);
  const next=more(data,data.nomenclatures,params.pageSize);
  const items=data.nomenclatures.map(n=>{
    const name=title(n?.name);
    valid(name);
    if(menu&&n.isParent)return {name,folder:true};
    const balance=n.balance==null?null:String(n.balance);
    valid(balance===null||/^-?\d{1,15}([.,]\d{1,9})?$/.test(balance));
    return {name,balance,...(menu?{unit:title(n.unit),price:n.cost==null?null:amount(n.cost)}:{})};
  });
  if(menu&&next&&b.page>=39){
    const position=data.nomenclatures.at(-1)?.hierarchicalId;
    valid(isId(position)&&position!==b.position);
    return {items,next,page:b.page,position};
  }
  return {items,next,page:b.page};
}
