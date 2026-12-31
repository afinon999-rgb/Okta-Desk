import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {database} from '../scripts/local-db.mjs';
import {localBucket} from '../scripts/local-bucket.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {createSession} from '../src/server/local-auth.js';
import {handleApi} from '../src/server/api.js';
import {sales,prestoReport} from '../src/server/presto-reports.js';

const origin='https://desk.oktabrew.ru',day='2025-03-19';
const sale={CompanyINN:'0000000000',Key:'test-sale',TotalPrice:350.1,Deleted:false,Return:false,Customer:'private-customer'};
const orders=[sale,sale,{...sale,TotalPrice:-50.1,Return:true,Key:'refund'},{...sale,TotalPrice:900,Deleted:true,Key:'removed'}];
const connect=(region,clientId,revision=null)=>({action:'connect',region,clientId,secret:'synthetic-'+clientId,revision,confirm:!!revision});

async function fixture(t){
  const DB=database(),folder=await mkdtemp(path.join(tmpdir(),'desk-report-'));
  const env={DB,BUCKET:localBucket(folder),OKTA_PUBLIC_ORIGIN:origin,TEAM_OWNER_EMAIL:'test@test.invalid'};
  t.after(async()=>{DB.close();await rm(folder,{recursive:true,force:true});});
  const run=sql=>DB.prepare(sql).run();
  await run("INSERT INTO members(id,name,role,joined_at,home_format,active_format) VALUES('test','Тест','manager',1,'brew','brew')");
  await approveFixture(DB,'test');
  await run("INSERT INTO settings VALUES('owner/test')");
  await run("INSERT INTO local_accounts(member_id,email,password_hash) VALUES('test','test@test.invalid','-')");
  const cookie=(await createSession(DB,'test',1)).split(';')[0];
  const calls=[],logs=[];
  t.mock.method(console,'info',(...args)=>logs.push(args));
  const upstream=t.mock.method(globalThis,'fetch',async(url,init)=>{
    const u=new URL(url);
    calls.push({url:u,init});
    if(u.origin==='https://online.saby.ru'&&u.pathname==='/oauth/service/'){
      const {app_client_id:id,app_secret:secret}=JSON.parse(init.body);
      if(secret!=='synthetic-'+id)return new Response('private-saby-error',{status:401});
      return Response.json({token:'test-session-'+id});
    }
    const a=init.headers['X-SBISAccessToken']==='test-session-101';
    const id=a?11:22;
    if(u.pathname==='/retail/point/list')return Response.json({salesPoints:[{id,name:'Точка '+id,prices:[id+5],phones:['private-phone']}],outcome:{hasMore:false}});
    if(u.pathname==='/retail/order/list')return Response.json({orders:a?orders:[{...sale,TotalPrice:200.25}]});
    if(u.pathname==='/retail/nomenclature/stop-list')return Response.json({nomenclatures:[],outcome:false});
    if(u.pathname==='/service/'&&u.hostname==='online.sbis.ru'){
      if(JSON.parse(init.body).method==='СБИС.СписокДокументов')return Response.json({result:{Документ:[],Навигация:{ЕстьЕще:'Нет'}}});
      throw Error();
    }
    if(u.pathname==='/retail/v2/nomenclature/list'&&u.searchParams.get('searchString'))return Response.json({
      nomenclatures:[{id:73,name:'Эспрессо',cost:a?155:205,reason:'private-reason'}],outcome:false});
    if(u.pathname==='/retail/v2/nomenclature/list')return Response.json({nomenclatures:[{name:'Кофе',cost:190,balance:'2.5',unit:'кг',reason:'private-reason'}],outcome:true});
    throw Error('unexpected source');
  });
  async function send(body,expected=200,headers={},host=origin){
    const res=await handleApi(new Request(host+'/api/owner-presto',{
      method:body?'POST':'GET',headers:{cookie,origin:host,'X-Okta-Format':'brew','X-Okta-Account':'test','Content-Type':'application/json',...headers},
      body:body?JSON.stringify(body):undefined}),env);
    const data=await res.json();
    assert.equal(res.status,expected,JSON.stringify(data));
    assert.equal(res.headers.get('Cache-Control'),'no-store');
    assert.doesNotMatch(JSON.stringify([data,logs]),/private-|synthetic-|test-session-|0000000000/);
    return data;
  }
  return {send,DB,run,calls,upstream,env};
}
test('Presto requires approved personal owner, brew, local login, matching origin and account',async t=>{
  const {send,run,calls}=await fixture(t);
  const b=connect('kmv','101');
  assert.deepEqual((await send({action:'status'})).accounts,{kmv:null,msk:null});
  await send(null,405);
  await send(b,403,{},'https://preview.invalid');
  for(const headers of [{cookie:''},{origin:'https://preview.invalid'},{'X-Okta-Format':'fest'},{'X-Okta-Account':''}])await send(b,403,headers);
  await send({action:'payment',region:'kmv'},400);
  await send({...b,region:'all'},400);
  await run("UPDATE members SET active_format='fest'");
  await send(b,403);
  await run("UPDATE members SET active_format='brew',role='member'");
  await send(b,403);
  await run("UPDATE members SET role='manager'");
  await run("DELETE FROM settings WHERE id='owner/test'");
  await send(b,403);
  assert.equal(calls.length,0);
});
test('separate encrypted accounts, per-point totals, catalog and stop list, no queue or raw customer fields',async t=>{
  const {send,DB,calls}=await fixture(t);
  const a=await send(connect('kmv','101')),b=await send(connect('msk','202'));
  assert.notEqual(a.revision,b.revision);
  assert.deepEqual(a.points,[{id:11,name:'Точка 11',prices:[16]}]);
  const rows=(await DB.prepare("SELECT id FROM settings WHERE id GLOB 'presto-v1/*'").all()).results;
  assert.equal(rows.length,2);
  assert.doesNotMatch(JSON.stringify(rows),/synthetic-|test-session-|app_secret/);
  const qa={region:'kmv',revision:a.revision,action:'sales',pointId:11,day};
  const qb={...qa,region:'msk',revision:b.revision,pointId:22};
  const x=(await send(qa)).report,y=(await send(qb)).report;
  assert.equal(x.duplicates,1);
  assert.deepEqual(x.groups[0],{count:1,gross:35010,returned:5010,refunds:1,deleted:1,net:30000});
  assert.equal(y.groups[0].net,20025);
  assert.equal(x.groups[0].net+y.groups[0].net,50025);
  await send({...qa,pointId:22},409);
  await send({...qa,revision:b.revision},409);
  await send({...qa,action:'menu',page:0,priceListId:27},409);
  const menu=(await send({...qa,action:'menu',page:0,priceListId:16})).report;
  assert.deepEqual(menu,{items:[{name:'Кофе',price:19000,balance:'2.5',unit:'кг'}],next:true,page:0});
  assert.deepEqual((await send({...qb,action:'stop',page:0})).report,{items:[],next:false,page:0});
  for(const {url,init} of calls){
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    assert.equal(url.origin,init.method==='POST'?'https://online.saby.ru':'https://api.sbis.ru');
    assert.doesNotMatch(url.href,/test-session|synthetic/);
    if(url.pathname==='/retail/order/list'){
      assert.equal(url.searchParams.get('fromDateTime'),day+' 00:00:00');
      assert.equal(url.searchParams.get('toDateTime'),day+' 23:59:59');
    }
  }
});
test('failed replacement preserves old account, rotation invalidates old revision, removal is explicit',async t=>{
  const {send}=await fixture(t);
  const a=await send(connect('kmv','301'));
  await send(connect('msk','301'),409);
  await send({...connect('kmv','302',a.revision),secret:'wrong-key'},422);
  const current=async()=>(await send({action:'status'})).accounts.kmv;
  assert.equal(await current(),a.revision);
  const b=await send(connect('kmv','302',a.revision));
  await send({region:'kmv',action:'points',revision:a.revision},409);
  const remove={region:'kmv',revision:b.revision,action:'disconnect'};
  await send(remove,400);
  await send({...remove,confirm:true});
  assert.equal(await current(),null);
  await send({...remove,action:'points'},409);
});
test('upstream failures do not expose error bodies or present partial totals',async t=>{
  const {send,upstream}=await fixture(t);
  const {revision}=await send(connect('kmv','401'));
  const q={region:'kmv',action:'points',revision};
  upstream.mock.mockImplementationOnce(async()=>new Response('private-error',{status:429}));
  await send(q,429);
  upstream.mock.mockImplementation(async()=>new Response('private-error',{status:403}));
  await send(q,422);
});
test('sales pagination, entity separation and failure on ambiguous records',async()=>{
  const get=async(_,p)=>p.page===0?{orders:[sale],outcome:{hasMore:true}}:{orders:[{...sale,CompanyINN:'1111111111',Key:'other'}],outcome:false};
  assert.equal((await sales(get,11,day)).groups.length,2);
  for(const data of [{},{orders:[sale,{...sale,TotalPrice:22}]},{orders:[{...sale,TotalPrice:-1}]},{orders:[{...sale,TotalPrice:1.003}]},{orders:[],outcome:true},{orders:[{...sale,Deleted:null}]}]){
    await assert.rejects(sales(async()=>data,11,day),e=>e.status===502);
  }
  await assert.rejects(sales(async()=>({orders:[sale],outcome:true}),11,day),e=>e.status===502);
});
test('stable company labels across reordered reports without tax IDs',async()=>{
  const other={...sale,Company:18,CompanyINN:'2222222222',Key:'new'};
  const a=await sales(async()=>({orders:[sale,other]}),11,day);
  const b=await sales(async()=>({orders:[other,sale]}),11,day);
  assert.equal(a.groups[0].label,b.groups[1].label);
  assert.equal(a.groups[1].label,'Организация №18');
  assert.doesNotMatch(JSON.stringify(a),/0000000000|2222222222/);
});
test('menu moves past 1000 positions using hierarchicalId and refuses repeated cursor',async()=>{
  const points=[{id:2,prices:[8]}],q={action:'menu',pointId:2,priceListId:8,page:39};
  const get=async(_,params)=>{
    if(params.order){assert.equal(params.position,1245);assert.equal(params.order,'after');assert.ok(!('page' in params));}
    else assert.equal(params.page,39);
    return {nomenclatures:[{name:'Десерты',hierarchicalId:1245,isParent:true}],outcome:true};
  };
  const page=await prestoReport(get,q,points);
  assert.equal(page.position,1245);
  await assert.rejects(prestoReport(get,{...q,page:40,position:page.position},points),e=>e.status===502);
});
test('when credentials change during a request the previous report is discarded',async t=>{
  const {send,upstream}=await fixture(t);
  const {revision}=await send(connect('kmv','501'));
  const ready=Promise.withResolvers(),release=Promise.withResolvers();
  upstream.mock.mockImplementationOnce(async()=>{
    ready.resolve();
    await release.promise;
    return Response.json({salesPoints:[{id:22,name:'Старая точка'}]});
  });
  const slow=send({region:'kmv',revision,action:'points'},409);
  await ready.promise;
  await send(connect('kmv','502',revision));
  release.resolve();
  await slow;
});

async function orderFixture(t,clientId='601'){
  const {send,upstream}=await fixture(t);
  const {revision}=await send(connect('kmv',clientId));
  const externalId='00000000-0000-4000-8000-000000000001';
  const base={region:'kmv',revision,pointId:22,externalId,action:'order'};
  const data={externalId,pointId:22,number:'T-8',delivery:{persons:2,isPickup:false,address:'private-address',paymentType:1},
    datetime:'2025-03-19 10:00:00',customer:{name:'private-customer',phone:'private-phone'},totalPrice:250.25,totalSum:250.25,
    nomenclatures:[{name:'Тест',count:1,cost:250.25}],comment:'С собой'};
  const puts=[];
  const flags={};
  upstream.mock.mockImplementation(async(url,init)=>{
    const u=new URL(url);
    if(u.pathname==='/oauth/service/')return Response.json({token:'test-session-601'});
    if(u.pathname==='/retail/point/list')return Response.json({salesPoints:[{id:22,name:'Точка'},{id:23,name:'Другая'}]});
    if(u.pathname==='/retail/order/'+externalId&&init.method==='GET')return Response.json(data,{headers:flags.noVersion?{}:{ETag:'"test-order"'}});
    if(u.pathname==='/retail/order/'+externalId+'/state')return Response.json({state:1,payState:0,payments:[]});
    if(init.method==='PUT'){
      const body=JSON.parse(init.body);
      puts.push({body,url,init});
      if(flags.drop)throw Error('private-error');
      if(!flags.ignore)Object.assign(data,body);
      if(flags.changed)data.totalPrice+=1;
      if(flags.moved)data.delivery.address='private-changed';
      return new Response(null,{status:204});
    }
    throw Error('unexpected path');
  });
  const edit=async()=>({...base,action:'updateOrder',version:(await send(base)).report.version,confirm:true,comment:'Без сахара',persons:3});
  return {send,base,data,puts,edit,flags};
}
test('delivery edit is point bound and confirmed; only service fields change and amounts stay identical',async t=>{
  const {send,base,data,puts,edit}=await orderFixture(t);
  const before=structuredClone(data);
  const {report}=await send(base);
  assert.deepEqual(Object.keys(report).sort(),['comment','datetime','editable','number','persons','version']);
  await send({...base,pointId:23},422);
  await send({...base,externalId:'invalid'},400);
  const patch=await edit();
  await send({...patch,confirm:false},400);
  await send({...patch,persons:-1},400);
  await send({...patch,pointId:23},422);
  await send({...patch,comment:'С собой',persons:2},400);
  assert.equal(puts.length,0);
  const changed=await send({...patch,totalPrice:1,nomenclatures:[],customer:{},delivery:{address:'other'}});
  assert.equal(changed.report.verified,true);
  assert.equal(changed.report.comment,patch.comment);
  assert.equal(changed.report.persons,3);
  assert.equal(puts.length,1);
  assert.equal(puts[0].url,'https://api.sbis.ru/retail/order/'+base.externalId+'/update');
  assert.equal(puts[0].init.redirect,'error');
  assert.equal(puts[0].init.headers['If-Match'],'"test-order"');
  assert.deepEqual(puts[0].body,{...before,comment:patch.comment,delivery:{...before.delivery,persons:3}});
  assert.equal(data.totalPrice-before.totalPrice,0);
  await send(patch,409);
  assert.equal(puts.length,1);
});
test('delivery edit rejects missing version and concurrent changes before PUT',async t=>{
  const {send,data,puts,edit,flags}=await orderFixture(t,'602');
  const patch=await edit();
  flags.noVersion=true;
  assert.equal((await send({...patch,action:'order'})).report.editable,false);
  await send(patch,422);
  flags.noVersion=false;
  data.customer.name='private-other';
  await send(patch,409);
  assert.equal(puts.length,0);
});
test('delivery edit does not retry dropped requests or confirm mismatched snapshots',async t=>{
  const {send,data,puts,edit,flags}=await orderFixture(t,'603');
  for(const flag of ['drop','ignore','changed','moved']){
    data.comment='Исходное';data.delivery.persons=2;
    const b=await edit(),before=puts.length;
    flags[flag]=true;
    const result=await send(b,502);
    assert.match(result.error,/не подтверждён/);
    assert.equal(puts.length,before+1);
    flags[flag]=false;
  }
});

test('product chat reads the selected regional card without a Saby connection, never a service URL',async t=>{
  const {send,env,calls}=await fixture(t);
  const sources={};
  for(const slot of ['kmv','moscow','kitchen'])sources[slot]={url:'private-source',checkedAt:1,
    cards:[{section:slot,title:'Латте',lines:['Молоко 200 мл'],anchor:'private-heading'}]};
  const bucket=env.BUCKET;
  await bucket.put('files/6a2af806-cc79-4833-b1ef-99f09fa42b11/dad06628-1693-4152-b994-fbcd2e920c3c',
    new TextEncoder().encode(JSON.stringify({sources})));
  const q={action:'recipes',region:'msk',query:'латте',revision:null};
  await send(q,409,{'X-Okta-Account':'other'});
  const data=await send(q);
  assert.deepEqual(data.report.items.map(it=>[it.section,it.common]),[['moscow',false],['kitchen',true]]);
  assert.deepEqual((await send({...q,region:'kmv'})).report.items.map(it=>it.section),['kmv','kitchen']);
  assert.equal(calls.length,0);
});
test('price and documents have owner, account, revision and menu guards',async t=>{
  const {send,calls}=await fixture(t);
  const a=await send(connect('kmv','101')),b=await send(connect('msk','202'));
  const q={action:'findPrice',region:'msk',revision:b.revision,pointId:22,priceListId:27,query:'Эспрессо'};
  await send(q,409,{'X-Okta-Account':'wrong'});
  await send({...q,region:'kmv'},409);
  await send({...q,priceListId:16},409);
  await send({...q,pointId:11},409);
  assert.equal((await send(q)).report.items[0].price,20500);
  assert.equal((await send({...q,region:'kmv',revision:a.revision,pointId:11,priceListId:16})).report.items[0].price,15500);
  const request={action:'purchases',region:'kmv',revision:a.revision,query:'молока',from:day,to:day};
  await send(request,403,{'X-Okta-Format':'fest'});
  await send({...request,revision:b.revision},409);
  assert.equal((await send(request)).report.checked,0);
  assert.equal(calls.filter(c=>c.url.pathname==='/service/').length,1);
  assert.equal(calls.at(-1).init.headers['X-SBISAccessToken'],'test-session-101');
  assert.equal(calls.filter(c=>c.init.method==='PUT').length,0);
});
