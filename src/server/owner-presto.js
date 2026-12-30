import {driveCatalog} from './drive-catalog.js';
import {productMatches} from '../presto-products.js';
import {incomingPurchases} from './presto-incoming.js';
import {deliveryOrder} from './presto-order.js';
import {ApiError,check,json,sha256} from './common.js';
import {personalOwner,readBoundedJSON} from './owner-ai.js';
import {wrappingKey} from './bot-token-vault.js';
import {archiveOrigin} from './common-archive.js';
import {forgetPresto,prestoService,prestoReport,salePoints} from './presto-reports.js';

const regions=['kmv','msk'];
const actions=['status','connect','disconnect','points','sales','stop','menu','order','updateOrder','findPrice','purchases','recipes'];
const encoder=new TextEncoder();
const hex=value=>Array.from(new Uint8Array(value),n=>n.toString(16).padStart(2,'0')).join('');
const bytes=value=>Uint8Array.from(value.match(/../g),pair=>parseInt(pair,16));
const unavailable='Невозможно открыть защищённое хранилище. Повторите позже.';
const changed='Подключение изменилось. Откройте Presto заново.';
const cipher=(scope,iv)=>({name:'AES-GCM',iv,additionalData:encoder.encode(scope)});

async function saved(db,scope){
  const row=await db.prepare('SELECT id FROM settings WHERE id GLOB ? LIMIT 1').bind(scope+'*').first('id');
  if(!row)return {revision:null};
  const [revision,fingerprint,nonce,ciphertext]=row.slice(scope.length).split('/');
  check(/^[a-f0-9-]{36}$/.test(revision)&&/^[a-f0-9]{64}$/.test(fingerprint)&&/^[a-f0-9]{24}$/.test(nonce)&&/^[a-f0-9]{32,4096}$/.test(ciphertext),unavailable,503);
  return {row,revision,fingerprint,nonce,ciphertext};
}
async function decrypt(env,scope,entry){
  try{
    const key=await wrappingKey(env.DB,env.BUCKET,false);
    const aad=scope+entry.revision+'/'+entry.fingerprint;
    const raw=await crypto.subtle.decrypt(cipher(aad,bytes(entry.nonce)),key,bytes(entry.ciphertext));
    return JSON.parse(new TextDecoder().decode(raw));
  }catch{throw new ApiError(503,unavailable);}
}
async function save(env,scope,other,previous,credentials,revision,fingerprint){
  const db=env.DB,iv=crypto.getRandomValues(new Uint8Array(12));
  const aad=scope+revision+'/'+fingerprint;
  const key=await wrappingKey(db,env.BUCKET,true);
  const sealed=await crypto.subtle.encrypt(cipher(aad,iv),key,encoder.encode(JSON.stringify(credentials)));
  const row=[aad,hex(iv),hex(sealed)].join('/');
  // Compare and swap, also reject duplicate connections across regions atomically.
  const unique=' AND NOT EXISTS(SELECT 1 FROM settings WHERE id GLOB ?)';
  const duplicate=other+'*/'+fingerprint+'/*';
  const write=previous.row
    ?db.prepare('UPDATE settings SET id=? WHERE id=?'+unique).bind(row,previous.row,duplicate)
    :db.prepare('INSERT INTO settings(id) SELECT ? WHERE NOT EXISTS(SELECT 1 FROM settings WHERE id GLOB ?)'+unique).bind(row,scope+'*',duplicate);
  check((await write.run()).meta.changes===1,changed,409);
}

async function run(env,owner,b,viewer){
  const db=env.DB,base='presto-v1/'+owner+'/';
  if(b.action==='status'){
    const pairs=await Promise.all(regions.map(async region=>[region,(await saved(db,base+region+'/')).revision]));
    return {accounts:Object.fromEntries(pairs)};
  }
  const scope=base+b.region+'/',other=base+regions.find(r=>r!==b.region)+'/';
  const old=await saved(db,scope);
  check(b.revision===old.revision,changed,409);
  if(b.action==='recipes'){
    check(typeof b.query==='string'&&b.query.trim()&&b.query.length<=120,'Уточните название блюда.');
    const {sources}=await driveCatalog(env.BUCKET,viewer,b.region==='msk'?'moscow':'kmv');
    const items=[];
    let size=0,partial=false;
    for(const source of sources)for(const card of source.cards){
      if(!productMatches(card.title,b.query))continue;
      size+=card.lines.reduce((sum,l)=>sum+l.length,0);
      if(items.length>=25||size>180000){partial=true;break;}
      const {title,section,lines}=card;
      items.push({title,section,lines,checkedAt:source.checkedAt,common:source.slot==='kitchen'});
    }
    return {revision:old.revision,report:{items,partial}};
  }
  const connect=b.action==='connect';
  check(old.row||connect,'Сначала подключите кабинет.',409);
  if(b.action==='disconnect'){
    check(b.confirm===true,'Подтвердите отключение.');
    const result=await db.prepare('DELETE FROM settings WHERE id=?').bind(old.row).run();
    check(result.meta.changes===1,changed,409);
    forgetPresto(old.revision);
    return {revision:null};
  }
  let credentials,fingerprint;
  if(connect){
    check(!old.row||b.confirm===true,'Подтвердите замену подключения.');
    check(typeof b.clientId==='string'&&/^[1-9]\d{0,31}$/.test(b.clientId)&&typeof b.secret==='string'&&/^[!-~]{8,512}$/.test(b.secret),'Проверьте ID и защищённый ключ.');
    credentials={app_client_id:b.clientId,app_secret:b.secret};
    fingerprint=await sha256(base+b.clientId);
    check((await saved(db,other)).fingerprint!==fingerprint,'Этот ID уже привязан к другому кабинету.',409);
  }else credentials=await decrypt(env,scope,old);
  const revision=connect?crypto.randomUUID():old.revision;
  let keep=false;
  try{
    const get=await prestoService(credentials,revision);
    const points=await salePoints(get);
    const current=async()=>check((await saved(db,scope)).row===old.row,changed,409);
    let report;
    if(b.action==='purchases')report=await incomingPurchases(get,b);
    else if(b.action==='order'||b.action==='updateOrder'){
      check(points.some(p=>p.id===b.pointId),'Точка недоступна в этом кабинете.',409);
      report=await deliveryOrder(get,b,current);
    }else if(!connect&&b.action!=='points')report=await prestoReport(get,b,points);
    if(connect){
      await save(env,scope,other,old,credentials,revision,fingerprint);
      forgetPresto(old.revision);
    }else await current();
    keep=true;
    return {revision,checkedAt:Date.now(),points,report};
  }finally{if(!keep)forgetPresto(revision);}
}

// Called only after verifiedOwnerOnly has validated the local session and role.
export async function ownerPresto(req,env,v){
  check(req.method==='POST', 'Метод недоступен.',405);
  check(archiveOrigin(req,env)&&req.headers.get('Origin')===env.OKTA_PUBLIC_ORIGIN&&
    v.auth_method==='email'&&personalOwner(v,env)&&v.active_format==='brew'&&
    req.headers.get('X-Okta-Format')==='brew'&&req.headers.get('X-Okta-Account')===v.id,'Доступно только владельцу Окта-Брю.',403);
  let b;
  try{b=await readBoundedJSON(req,4096);}catch{throw new ApiError(400,'Проверьте формат запроса.');}
  check(actions.includes(b?.action)&&(b.action==='status'||regions.includes(b.region)),'Неизвестная команда Presto.');
  const owner=await sha256('presto/'+v.id);
  let status=500;
  try{
    const data=await run(env,owner,b,v);
    status=200;
    return json(data);
  }catch(e){
    if(e instanceof ApiError){status=e.status;throw e;}
    throw new ApiError(500,'Не удалось завершить запрос. Откройте Presto заново и проверьте подключение.');
  }finally{
    console.info('owner-presto',Date.now(),owner.slice(0,12),b.action,b.action==='status'?'all':b.region,status);
  }
}
