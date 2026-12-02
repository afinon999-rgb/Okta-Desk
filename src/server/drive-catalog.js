import {check} from './common.js';
import {recipeSlots,sourceLocation,readerKey,readGoogleCards} from './google-recipes.js';
import {validRecipeAnchor} from '../recipe-source.js';
import {scheduleRecipeArea} from '../roles.js';

const folder='files/6a2af806-cc79-4833-b1ef-99f09fa42b11/';
const catalogKey=folder+'dad06628-1693-4152-b994-fbcd2e920c3c';
const credentialKey=folder+'af89bee0-b824-42fd-9ac7-c1fdd2978b78';
// These service-owned objects have no attachment record or staff download URL.
const stores=new WeakMap();
function store(bucket){
  check(bucket,'Хранилище техкарт временно недоступно.',503);
  if(!stores.has(bucket))stores.set(bucket,{tail:Promise.resolve(),pending:new Map(),catalog:null,until:0});
  return stores.get(bucket);
}
async function readObject(bucket,key){
  const object=await bucket.get(key);
  return object?JSON.parse(new TextDecoder().decode(await object.arrayBuffer())):null;
}
async function putObject(bucket,key,value){
  await bucket.put(key,new TextEncoder().encode(JSON.stringify(value)),{httpMetadata:{contentType:'application/json'}});
}
async function catalog(bucket){
  const state=store(bucket);
  if(state.catalog&&state.until>Date.now())return state.catalog;
  const previous=state.catalog;
  const current=await readObject(bucket,catalogKey)||{sources:{}};
  if(state.catalog===previous){state.catalog=current;state.until=Date.now()+60000;}
  return state.catalog;
}
function serialize(bucket,job){
  const state=store(bucket);
  const next=state.tail.then(job);
  state.tail=next.catch(()=>{});
  return next;
}
async function saveCatalog(bucket,value){
  await putObject(bucket,catalogKey,value);
  const state=store(bucket);
  state.catalog=value;state.until=Date.now()+60000;
}
function requireStaff(viewer){
  check(viewer.staff_access&&['brew','fest'].includes(viewer.active_format)&&viewer.role!=='assistant'&&scheduleRecipeArea(viewer)!=='none','Нет доступа к техкартам.',403);
}
function requireOwner(viewer){requireStaff(viewer);check(viewer.is_owner,'Подключение источников доступно владельцу.',403);}
function canReadSlot(viewer,slot){
  const area=scheduleRecipeArea(viewer);
  return !area||area===(slot==='kitchen'?'kitchen':'bar');
}
function scopedSlots(zone,viewer){
  check(zone==='moscow'||zone==='kmv','Выберите регион техкарт.');
  return [zone,'kitchen'].filter(slot=>canReadSlot(viewer,slot));
}
function validCards(input,slot){
  check(Array.isArray(input)&&input.length<=2500,'Проверьте список техкарт.');
  return input.map(card=>{
    check(card&&typeof card.title==='string'&&card.title.trim()&&card.title.length<=1000&&
      typeof card.section==='string'&&card.section.length<=1000&&Array.isArray(card.lines)&&card.lines.length<=3000&&
      card.lines.every(line=>typeof line==='string'&&line.length<=60000),'Проверьте содержимое техкарты.');
    check(card.anchor===undefined||validRecipeAnchor(slot,card.anchor),'Проверьте положение блюда в документе Google.');
    return {section:card.section,title:card.title,lines:card.lines,...(card.anchor!==undefined&&{anchor:card.anchor})};
  });
}
export async function driveCatalog(bucket,viewer,zone){
  requireStaff(viewer);
  const slots=scopedSlots(zone,viewer),data=await catalog(bucket);
  return {sources:slots.flatMap(slot=>data.sources[slot]?[{slot,...data.sources[slot]}]:[])};
}
export async function driveSearch(bucket,viewer,params){
  requireStaff(viewer);
  const q=(params.get('search')||'').trim().toLocaleLowerCase('ru'),area=params.get('area')||'*';
  check(q.length<=150,'Сократите запрос.');
  const sources=bucket?(await catalog(bucket)).sources:{};
  const regions={};
  for(const zone of ['kmv','moscow']){
    const matches=[];
    for(const slot of scopedSlots(zone,viewer)){
      if(area!=='*'&&area!==(slot==='kitchen'?'kitchen':'bar'))continue;
      (sources[slot]?.cards||[]).forEach((card,i)=>{
        if(!q||[card.title,card.section,...card.lines].some(value=>value.toLocaleLowerCase('ru').includes(q))){
          matches.push({id:slot+'-'+i,title:card.title});
        }
      });
    }
    regions[zone]={total:matches.length,matches:matches.slice(0,5)};
  }
  return {regions};
}
export async function connectionInfo(bucket,viewer){
  requireOwner(viewer);
  const [data,reader]=await Promise.all([catalog(bucket),readObject(bucket,credentialKey)]);
  return {sources:Object.keys(data.sources),reader:reader?.client_email||''};
}
export async function connectDrive(bucket,viewer,body){
  requireOwner(viewer);store(bucket);
  if(body.type==='service_account'){
    await readerKey(body);
    await putObject(bucket,credentialKey,{type:body.type,client_email:body.client_email,private_key:body.private_key});
    return {reader:body.client_email};
  }
  check(body.format==='okta-desk-drive-1'&&body.sources&&Object.keys(body.sources).length===recipeSlots.length,'Выберите файл подключения техкарт.');
  const sources={};
  for(const slot of recipeSlots){
    const value=body.sources[slot],location=sourceLocation(slot,value?.url);
    check(Number.isSafeInteger(value.checkedAt)&&value.checkedAt>0&&value.checkedAt<=Date.now()+60000,'Проверьте дату копии.');
    sources[slot]={url:location.url,checkedAt:value.checkedAt,cards:validCards(value.cards,slot)};
  }
  await serialize(bucket,async()=>{
    const old=await catalog(bucket);
    for(const slot of recipeSlots){
      if(old.sources[slot]?.url===sources[slot].url&&old.sources[slot].checkedAt>=sources[slot].checkedAt)sources[slot]=old.sources[slot];
    }
    await saveCatalog(bucket,{sources});
  });
  return {connected:true};
}
export async function refreshDrive(bucket,viewer,slot,fetcher=fetch){
  requireStaff(viewer);check(recipeSlots.includes(slot),'Выберите источник.');
  check(canReadSlot(viewer,slot),'Нет доступа к техкартам этого направления.',403);
  const state=store(bucket),initial=(await catalog(bucket)).sources[slot];
  check(initial,'Владелец ещё не подключил этот источник.',409);
  if(state.pending.has(slot))return state.pending.get(slot);
  const pending=(async()=>{
    const reader=await readObject(bucket,credentialKey);
    check(reader,'Сохранённые техкарты доступны. Для обновления из Google владельцу нужно подключить аккаунт чтения.',409);
    const cards=validCards(await readGoogleCards(reader,slot,sourceLocation(slot,initial.url),fetcher),slot);
    return serialize(bucket,async()=>{
      const current=await catalog(bucket);
      check(current.sources[slot]?.url===initial.url,'Источник изменился. Откройте раздел заново.',409);
      const source={url:initial.url,cards,checkedAt:Date.now()};
      await saveCatalog(bucket,{sources:{...current.sources,[slot]:source}});
      return {slot,...source};
    });
  })();
  state.pending.set(slot,pending);
  try{return await pending;}finally{state.pending.delete(slot);}
}
