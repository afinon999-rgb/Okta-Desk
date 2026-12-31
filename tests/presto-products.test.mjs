import test from 'node:test';
import assert from 'node:assert/strict';
import {ingredient,productIntent,productMatches,costCard,replacement} from '../src/presto-products.js';
import {prestoService,prestoReport,forgetPresto} from '../src/server/presto-reports.js';

const lines=['Молоко · 200 · мл','Зерно — 18 г'];
const milk={name:'Молоко',price:100,day:'2025-01-03',unit:'л'};
const grain={name:'Зерно',price:1500,day:'2025-01-02',unit:'кг'};
const oats={name:'Овсяное молоко',price:140,day:'2025-01-03',unit:'л'};
test('regional phrases, follow-ups and card changes keep explicit scope',()=>{
  const q=(s,prev)=>productIntent(s,'kmv',prev);
  const a=q('МСК какая розничная цена на латте 300 мл?');
  assert.deepEqual(a,{kind:'price',region:'msk',query:'латте 300 мл',newPrice:undefined});
  assert.equal(q('Измени цену капучино 300 мл на 320 ₽ в КМВ').newPrice,32000);
  assert.equal(q('Поменяй розничную стоимость латте на 320,5 ₽').newPrice,32050);
  assert.equal(q('Измени цену на 320 в Москве',a).query,a.query);
  assert.throws(()=>q('Измени цену на 320 в КМВ',a));
  assert.throws(()=>q('МСК или КМВ цена латте'));
  assert.throws(()=>q('Подними цену латте на 25'));
  assert.throws(()=>q('Измени цену латте на 0,00'));
  assert.throws(()=>q('Измени цену латте на 1,111 ₽'));
  assert.throws(()=>q('Закрой чек'));
  assert.equal(q('Все закупки').query,'');
  assert.equal(q('Закупки молока с датой и поставщиком').query,'молока');
  assert.equal(q('Какая стоимость закупки молока?').query,'молока');
  assert.equal(q('Поставщики молока в Москве').region,'msk');
  assert.ok(productMatches('Молоко 3%','молока'));
  assert.equal(q('Закупки ягодного пюре').query,'ягодного пюре');
  assert.equal(q('Закупки ягод').query,'ягод');
  assert.throws(()=>q('Закупки молока за месяц'));
  assert.equal(q('Поставщики молока с датами в мск').query,'молока');
  assert.equal(q('Цены закупки молока по датам и поставщикам в КМВ').query,'молока');
  assert.equal(q('Закупки молока за неделю').period,'неделю');
  assert.equal(q('Сколько молока в латте?').query,'латте');
  const r=q('Состав и себестоимость латте');
  assert.equal(r.query,'латте');
  const edit=q('Замени молоко на овсяное молоко 200 мл в латте');
  assert.deepEqual(q('Замени молоко на овсяное молоко 200 мл',r),edit);
  assert.deepEqual(q('Замени молоко в латте на овсяное молоко 200 мл'),edit);
  assert.deepEqual(q('Замени в латте молоко на овсяное молоко 200 мл'),edit);
});
test('one serving costs 47 in KMV and 51 in Moscow, using the latest unit price per region',()=>{
  const kmv=costCard(lines,[grain,milk,{...milk,price:90,day:'2025-01-01'}]);
  assert.equal(kmv.total,4700);
  assert.deepEqual(kmv.rows.map(r=>r.value),[20,27]);
  assert.equal(costCard(lines,[grain,{...milk,price:120}]).total,5100);
  assert.equal(costCard(['Молоко 100 мл'],[{...milk,price:90.05}]).total,901);
  assert.equal(costCard(['Молоко 50 мл'],[{...milk,price:90.3}]).total,452);
  assert.equal(costCard(['Молоко 0,2 л'],[{...milk,unit:'мл',price:.1}]).total,2000);
});
test('no full estimate for incomplete coverage, different names, ambiguous price, mass vs volume or unknown norms',()=>{
  for(const costs of [[milk],[milk,{...grain,unit:'л'}],[milk,grain,{...grain,price:1410}],[grain,{...milk,name:'Молоко 3%'}]])
    assert.equal(costCard(lines,costs).total,null);
  assert.equal(costCard(lines,[grain,milk],true).total,null);
  assert.equal(costCard([...lines,'неясный выход'],[milk,grain]).total,null);
  assert.equal(costCard([],[]).total,null);
  assert.equal(costCard(lines,[grain,grain,milk]).total,4700);
});
test('ingredient proposals are explicit and leave the source unchanged',()=>{
  const proposal=replacement(lines,{before:'молоко',after:'овсяное молоко'});
  assert.equal(proposal.kept,true);
  assert.equal(costCard(proposal.lines,[grain,milk,oats]).total,5500);
  assert.equal(costCard(lines,[grain,milk,oats]).total,4700);
  assert.equal(costCard(replacement(lines,{before:'Молоко',after:'Овсяное молоко 150 мл'}).lines,[grain,oats]).total,4800);
  for(const after of ['овсяное -150 мл','овсяное 200-250 мл','овсяное 0 мл','овсяное 12','овсяное 5 ложек','зерно']){
    assert.throws(()=>replacement(lines,{before:'молоко',after}));
  }
  assert.equal(ingredient('Вода 10–20 мл'),null);
  assert.throws(()=>replacement([...lines,lines[0]],{before:'Молоко',after:'Овсяное'}));
  assert.throws(()=>replacement(lines,{before:'молок',after:'Овсяное'}));
});
test('menu price is scoped to the current point and shows shared price lists',async()=>{
  const points=[{id:2,name:'A',prices:[8]},{id:3,name:'B',prices:[8,9]},{id:4,name:'C',prices:[9]}];
  const query={action:'findPrice',pointId:2,priceListId:8,query:'латте'};
  let calls=0;
  const get=async(path,p)=>{
    calls++;
    assert.equal(path,'v2/nomenclature/list');
    assert.deepEqual(p,{pointId:2,priceListId:8,page:0,pageSize:25,searchString:'латте'});
    return {outcome:false,nomenclatures:[{isParent:true},{published:false},{id:90,name:'Латте',nomNumber:'A1',unit:'шт',cost:290.10,internal:'x'},{id:91,name:'Латте'}]};
  };
  for(const other of [{pointId:77},{priceListId:9},{query:''}])await assert.rejects(prestoReport(get,{...query,...other},points));
  const result=await prestoReport(get,query,points);
  assert.equal(calls,1);
  assert.deepEqual(result.shared,[{id:2,name:'A'},{id:3,name:'B'}]);
  assert.deepEqual(result.items[0],{id:90,code:'A1',name:'Латте',unit:'шт',price:29010});
  assert.equal(result.items[1].price,null);
});
test('document RPC is read-only and untrusted downloads never receive a service token',async t=>{
  const id=crypto.randomUUID(),requests=[];
  t.after(()=>forgetPresto(id));
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    requests.push({url,init});
    if(url.endsWith('/oauth/service/'))return Response.json({token:'synthetic'});
    if(url.includes('point/list'))return Response.json({salesPoints:[]});
    if(url.includes('/service/?'))return Response.json({result:{Документ:[]}});
    return new Response(new Uint8Array([0xcc,0xee,0xeb,0xee,0xea,0xee]));
  });
  const get=await prestoService({app_client_id:'local-test'},id);
  await get('point/list');
  await assert.rejects(get.edo('СБИС.ЗаписатьДокумент',{}));
  await get.edo('СБИС.СписокДокументов',{Фильтр:{}});
  assert.equal(requests[2].url,'https://online.sbis.ru/service/?srv=1');
  assert.equal(requests[2].init.headers['X-SBISAccessToken'],'synthetic');
  for(const url of ['http://online.sbis.ru/','https://online.sbis.ru.invalid/','https://demo@online.sbis.ru/'])
    await assert.rejects(get.invoiceXml(url));
  assert.equal(requests.length,3);
  await assert.rejects(get.invoiceXml('https://online.sbis.ru/demo'));
  assert.equal(requests[3].init.headers,undefined);
  assert.equal(requests[3].init.redirect,'error');
  assert.equal(requests[3].init.credentials,'omit');
});
