import {check,str,sha256} from './common.js';
import {recipeSlots,sourceLocation,kitchenSheets,readerKey,readGoogleCards} from './google-recipes.js';
import {recipeDepartment} from '../roles.js';
import {validRecipeAnchor} from '../recipe-source.js';
import {recipeCardId,recipeSearchWords,recipeSearchIndex} from '../shared.js';

const folder='files/6a2af806-cc79-4833-b1ef-99f09fa42b11/';
// Existing unsuffixed objects belong to Okta-Brew.
const keys={
  brew:{catalog:folder+'dad06628-1693-4152-b994-fbcd2e920c3c',reader:folder+'af89bee0-b824-42fd-9ac7-c1fdd2978b78'},
  fest:{
    catalog:'files/edd95303-2507-4e15-8d0b-a168ba7af14d/66a94066-67a4-4a46-98e3-ff32b763d94d',
    reader:'files/edd95303-2507-4e15-8d0b-a168ba7af14d/c0377959-a65b-4c7a-a0cb-43d154778c33'
  }
};
const catalogCacheMs=60000;
// These service-owned objects have no attachment record or staff download URL.
const stores=new WeakMap();
function store(bucket,workspace){
  check(bucket,'Хранилище техкарт временно недоступно.',503);
  check(Object.hasOwn(keys,workspace),'Выберите формат заведения.');
  if(!stores.has(bucket))stores.set(bucket,new Map());
  const formats=stores.get(bucket);
  if(!formats.has(workspace))formats.set(workspace,{tail:Promise.resolve(),pending:new Map(),catalog:null,etag:null,until:0,loading:null});
  return formats.get(workspace);
}
async function objectJson(object){
  return object?JSON.parse(new TextDecoder().decode(await object.arrayBuffer())):null;
}
function readCredentials(bucket,workspace){
  return bucket.get(keys[workspace].reader).then(objectJson);
}
function putObject(bucket,key,value){
  return bucket.put(key,new TextEncoder().encode(JSON.stringify(value)),{httpMetadata:{contentType:'application/json'}});
}
async function loadCatalog(bucket,state,catalogKey){
  const previous=state.catalog;
  if(previous&&state.etag&&bucket.head){
    // A provider without usable metadata can still serve the saved JSON.
    const metadata=await bucket.head(catalogKey).catch(()=>null);
    if(state.catalog!==previous)return state.catalog;
    if(metadata?.etag===state.etag){
      state.until=Date.now()+catalogCacheMs;
      return previous;
    }
  }
  const object=await bucket.get(catalogKey);
  const current=await objectJson(object)||{sources:{}};
  // A local save can finish while the older object is being read.
  if(state.catalog===previous){
    state.catalog=current;
    state.etag=object?.etag;
    state.until=Date.now()+catalogCacheMs;
  }
  return state.catalog;
}
async function catalog(bucket,workspace){
  const state=store(bucket,workspace);
  if(state.catalog&&state.until>Date.now())return state.catalog;
  if(!state.loading){
    state.loading=loadCatalog(bucket,state,keys[workspace].catalog).finally(()=>{state.loading=null;});
  }
  return state.loading;
}
function serialize(bucket,workspace,job){
  const state=store(bucket,workspace);
  const next=state.tail.then(job);
  state.tail=next.catch(()=>{});
  return next;
}
// A manual Google refresh may replace a recipe or remove a row. Keep an owner-readable
// copy of the previous source before replacing the active catalog.
const uuidPart=hex=>[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-');
const revisionKey=id=>'files/'+uuidPart(id.slice(0,32))+'/'+uuidPart(id.slice(32));
async function saveCatalog(bucket,workspace,value,previous){
  const history=[...(previous.history||[])];
  for(const [slot,old] of Object.entries(previous.sources)){
    const current=value.sources[slot];
    if(current===old)continue;
    const content=source=>JSON.stringify([slot,source?.url,source?.sheets,source?.cards]);
    const oldText=content(old);
    if(oldText===content(current))continue;
    const id=await sha256(workspace==='brew'?oldText:workspace+'/'+oldText);
    if(!history.some(row=>row.id===id)){
      await putObject(bucket,revisionKey(id),old);
      history.unshift({id,slot,checkedAt:old.checkedAt,count:old.cards.length});
    }
  }
  if(history.length)value.history=history;
  const written=await putObject(bucket,keys[workspace].catalog,value);
  const state=store(bucket,workspace);
  state.catalog=value;state.etag=written?.etag;state.until=Date.now()+catalogCacheMs;
}
function requireStaff(viewer){
  check(viewer.staff_access&&['brew','fest'].includes(viewer.active_format)&&viewer.role!=='assistant'&&recipeDepartment(viewer)!=='none','Нет доступа к техкартам.',403);
}
function requireOwner(viewer){requireStaff(viewer);check(viewer.is_owner,'Подключение источников доступно владельцу.',403);}
function canReadSlot(viewer,slot){
  const area=recipeDepartment(viewer);
  return !area||area===(slot==='kitchen'?'kitchen':'bar');
}
function scopedSlots(zone){check(zone==='moscow'||zone==='kmv','Выберите регион техкарт.');return [zone,'kitchen'];}
function validCards(input,slot,sheets){
  check(Array.isArray(input)&&input.length<=2500,'Проверьте список техкарт.');
  const allowed=new Set(sheets?.map(s=>s.id)),seen=new Set();
  return input.map(card=>{
    check(card&&typeof card.title==='string'&&card.title.trim()&&card.title.length<=1000&&
      typeof card.section==='string'&&card.section.length<=1000&&Array.isArray(card.lines)&&card.lines.length<=3000&&
      card.lines.every(line=>typeof line==='string'&&line.length<=60000),'Проверьте содержимое техкарты.');
    const saved={section:card.section,title:card.title,lines:card.lines};
    if(card.anchor!==undefined){
      check(validRecipeAnchor(slot,card.anchor),'Проверьте положение блюда в документе Google.');
      saved.anchor=card.anchor;
    }
    if(sheets){
      const key=card.sheetId+'-'+card.row;
      check(allowed.has(card.sheetId)&&Number.isSafeInteger(card.row)&&card.row>0&&!seen.has(key),'Проверьте строки выбранных листов кухни.');
      seen.add(key);saved.sheetId=card.sheetId;saved.row=card.row;
      if(card.legacy!==undefined){
        check(card.sheetId===sheets[0].id&&Array.isArray(card.legacy)&&card.legacy.length<=2500&&
          card.legacy.every(i=>Number.isSafeInteger(i)&&i>=0&&i<2500&&!seen.has('legacy-'+i)),'Проверьте ссылки прежней версии.');
        for(const i of card.legacy)seen.add('legacy-'+i);
        saved.legacy=[...new Set(card.legacy)];
      }
    }
    return saved;
  });
}
export async function driveCatalog(bucket,viewer,zone,section=null){
  requireStaff(viewer);
  if(section!==null)check(recipeSlots.includes(section),'Выберите раздел техкарт.');
  if(section!==null)check(canReadSlot(viewer,section),'Нет доступа к техкартам этого направления.',403);
  const slots=(section===null?scopedSlots(zone):[section]).filter(slot=>canReadSlot(viewer,slot)),data=await catalog(bucket,viewer.active_format);
  return {sources:slots.flatMap(slot=>data.sources[slot]?[{slot,...data.sources[slot]}]:[])};
}
// An external reader receives saved card content. Source links and Google credentials stay in their owner-only flows.
export async function botRecipes(bucket,workspace,input,detail){
  const slot=input.section,offset=input.offset??0;
  check(recipeSlots.includes(slot),'Выберите раздел техкарт.');
  check(Number.isSafeInteger(offset)&&offset>=0,'Неизвестная страница.');
  const source=(await catalog(bucket,workspace)).sources[slot],cards=source?.cards||[];
  if(detail){
    const id=str(input.id,120),card=cards.find((entry,i)=>recipeCardId(slot,entry,i)===id);
    check(card,'Техкарта не найдена.',404);
    const text=card.lines.join('\n'),end=Math.min(text.length,offset+12000);
    check(offset<=text.length,'Неизвестная страница.');
    return {id,title:card.title,section:card.section,text:text.slice(offset,end),next:end<text.length?end:null};
  }
  const words=recipeSearchWords(str(input.search,150,false)),index=words.length?recipeSearchIndex(cards):null;
  const items=[];
  for(let i=offset;i<cards.length;i++){
    if(index&&!words.every(word=>index[i].includes(word)))continue;
    if(items.length===25)return {items,next:i};
    const card=cards[i];
    items.push({id:recipeCardId(slot,card,i),title:card.title,section:card.section});
  }
  return {items,next:null};
}
export async function driveSearch(bucket,viewer,params,separate=false){
  requireStaff(viewer);
  const q=(params.get('search')||'').trim().toLocaleLowerCase('ru'),area=params.get('area')||'*';
  check(q.length<=150,'Сократите запрос.');
  const sources=bucket?(await catalog(bucket,viewer.active_format)).sources:{},words=recipeSearchWords(q);
  const groups={};
  for(const zone of separate?recipeSlots:['kmv','moscow']){
    const matches=[];let total=0;
    for(const slot of separate?[zone]:scopedSlots(zone)){
      if(!canReadSlot(viewer,slot))continue;
      if(area!=='*'&&area!==(slot==='kitchen'?'kitchen':'bar'))continue;
      const cards=sources[slot]?.cards;
      if(!cards)continue;
      const index=words.length?recipeSearchIndex(cards):null;
      for(let i=0;i<cards.length;i++){
        if(index&&!words.every(word=>index[i].includes(word)))continue;
        total++;
        if(matches.length<5){
          const card=cards[i];
          matches.push(separate?{id:recipeCardId(slot,card,i),title:card.title,section:card.section}:{id:slot+'-'+i,title:card.title});
        }
      }
    }
    groups[zone]={total,matches};
  }
  return separate?{sections:groups}:{regions:groups};
}
export async function connectionInfo(bucket,viewer){
  requireOwner(viewer);
  const workspace=viewer.active_format;
  const [data,reader]=await Promise.all([catalog(bucket,workspace),readCredentials(bucket,workspace)]);
  const counts=Object.fromEntries(Object.entries(data.sources).map(([slot,source])=>[slot,source.cards.length]));
  return {sources:Object.keys(data.sources),counts,reader:reader?.client_email||'',...(data.history?.length&&{history:data.history})};
}
export async function archivedSource(bucket,viewer,id){
  requireOwner(viewer);
  const workspace=viewer.active_format;
  const item=(await catalog(bucket,workspace)).history?.find(row=>row.id===id);
  check(item,'Версия техкарт не найдена.',404);
  const object=await bucket.get(revisionKey(id));
  check(object,'Архив техкарт недоступен.',503);
  return new Response(object.body,{headers:{'Content-Type':'application/json','Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff','Content-Disposition':'attachment; filename="recipes-'+item.slot+'-'+item.checkedAt+'.json"'}});
}
export async function connectDrive(bucket,viewer,body){
  requireOwner(viewer);
  const workspace=viewer.active_format;
  store(bucket,workspace);
  if(body.type==='service_account'){
    await readerKey(body);
    await putObject(bucket,keys[workspace].reader,{type:body.type,client_email:body.client_email,private_key:body.private_key});
    return {reader:body.client_email};
  }
  check(body.format==='okta-desk-drive-1'&&body.sources&&Object.keys(body.sources).length===recipeSlots.length,'Выберите файл подключения техкарт.');
  const sources={};
  for(const slot of recipeSlots){
    const value=body.sources[slot],location=sourceLocation(slot,value?.url);
    check(Number.isSafeInteger(value.checkedAt)&&value.checkedAt>0&&value.checkedAt<=Date.now()+60000,'Проверьте дату копии.');
    const sheets=slot==='kitchen'?kitchenSheets(value.sheets,location.gid):undefined;
    sources[slot]={url:location.url,checkedAt:value.checkedAt,cards:validCards(value.cards,slot,sheets),...(sheets&&{sheets})};
  }
  await serialize(bucket,workspace,async()=>{
    const old=await catalog(bucket,workspace);
    for(const slot of recipeSlots){
      const oldSource=old.sources[slot],next=sources[slot];
      if(oldSource?.url===next.url&&((oldSource.sheets&&!next.sheets)||oldSource.checkedAt>next.checkedAt||
        (oldSource.checkedAt===next.checkedAt&&(!next.sheets||oldSource.sheets))))sources[slot]=oldSource;
    }
    await saveCatalog(bucket,workspace,{sources},old);
  });
  return {connected:true};
}
export async function refreshDrive(bucket,viewer,slot,fetcher=fetch){
  requireStaff(viewer);check(recipeSlots.includes(slot),'Выберите источник.');
  check(canReadSlot(viewer,slot),'Нет доступа к техкартам этого направления.',403);
  const workspace=viewer.active_format;
  const state=store(bucket,workspace),initial=(await catalog(bucket,workspace)).sources[slot];
  check(initial,'Владелец ещё не подключил этот источник.',409);
  if(state.pending.has(slot))return state.pending.get(slot);
  const pending=(async()=>{
    const reader=await readCredentials(bucket,workspace);
    check(reader,'Сохранённые техкарты доступны. Для обновления из Google владельцу нужно подключить аккаунт чтения.',409);
    const fresh=await readGoogleCards(reader,slot,sourceLocation(slot,initial.url),fetcher,initial.sheets);
    const cards=validCards(fresh.cards,slot,fresh.sheets);
    return serialize(bucket,workspace,async()=>{
      const current=await catalog(bucket,workspace);
      const previous=current.sources[slot];
      check(previous?.url===initial.url&&previous.checkedAt===initial.checkedAt&&
        JSON.stringify(previous.sheets)===JSON.stringify(initial.sheets),'Источник изменился. Откройте раздел заново.',409);
      const source={url:initial.url,cards,checkedAt:Date.now(),...(fresh.sheets&&{sheets:fresh.sheets})};
      await saveCatalog(bucket,workspace,{sources:{...current.sources,[slot]:source}},current);
      return {slot,...source};
    });
  })();
  state.pending.set(slot,pending);
  try{return await pending;}finally{state.pending.delete(slot);}
}
