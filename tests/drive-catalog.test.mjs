import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localBucket} from '../scripts/local-bucket.mjs';
import {botRecipes,driveCatalog,driveSearch,connectDrive,archivedSource,connectionInfo,refreshDrive} from '../src/server/drive-catalog.js';
import {documentCards,spreadsheetCards,sourceLocation,kitchenSheetCards,kitchenSheets} from '../src/server/google-recipes.js';
import {recipeSourceUrl} from '../src/recipe-source.js';
import {parseRoute} from '../src/client/navigation.js';
import {emojiMessageSize} from '../src/topics.js';

const staff={staff_access:true,active_format:'brew',role:'barChef'},owner={...staff,is_owner:true};
const links={kmv:'https://docs.google.com/document/d/fixture_document_one/edit',moscow:'https://docs.google.com/document/d/fixture_document_two/edit',
  kitchen:'https://docs.google.com/spreadsheets/d/fixture_test_workbook/edit?gid=7#gid=7'};
const kit=()=>({format:'okta-desk-drive-1',sources:Object.fromEntries(Object.entries(links).map(([slot,url])=>[slot,{url,checkedAt:1,
  cards:[{section:'Раздел',title:'Пример '+slot,lines:['Исходный текст, 0,25 г.']}]}]))});
const p=(style,text)=>({paragraph:{paragraphStyle:{namedStyleType:style},elements:[{textRun:{content:text+'\n'}}]}});
test('Drive read models preserve units, section notes, empty rows and the selected sheet',()=>{
  const cards=documentCards([p('HEADING_1','Раздел'),p('NORMAL_TEXT','Общие условия'),p('HEADING_2','Пример'),p('NORMAL_TEXT','0,25 г')]);
  assert.deepEqual(cards.map(c=>[c.title,c.lines]),[['Раздел',['Общие условия']],['Пример',['0,25 г']]]);
  assert.deepEqual(spreadsheetCards([['Пример','Шаг 1\nШаг 2'],[],['А — 1/2'],['Ещё','20 мл']]).map(c=>c.lines),[['Шаг 1\nШаг 2','А — 1/2'],['20 мл']]);
  assert.equal(sourceLocation('kitchen',links.kitchen).gid,7);
  for(const url of [links.kitchen.replace('docs.google.com','else.test'),links.kitchen.split('?')[0],links.kitchen.replace('spreadsheets','document')]){
    assert.throws(()=>sourceLocation('kitchen',url));
  }
});
test('approved employees in both formats read private saved recipes offline, guests, bots and pending applications cannot',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-drive-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir),net=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected Google request');});
  assert.deepEqual((await driveCatalog(bucket,staff,'kmv')).sources,[]);
  await assert.rejects(connectDrive(bucket,staff,kit()),{status:403});
  await connectDrive(bucket,owner,kit());
  const festOwner={...owner,active_format:'fest'};
  assert.deepEqual((await driveCatalog(bucket,festOwner,'kmv')).sources,[]);
  assert.equal((await driveSearch(bucket,festOwner,new URLSearchParams({search:'Пример'}),true)).sections.kmv.total,0);
  assert.deepEqual((await connectionInfo(bucket,festOwner)).sources,[]);
  await assert.rejects(refreshDrive(bucket,festOwner,'kmv'),{status:409});
  assert.deepEqual((await botRecipes(bucket,'fest',{section:'kmv'},false)).items,[]);
  const fest=kit();fest.sources.kmv.cards[0].title='Отдельная техкарта Фест';
  await connectDrive(bucket,festOwner,fest);
  assert.equal((await driveCatalog(bucket,festOwner,null,'kmv')).sources[0].cards[0].title,'Отдельная техкарта Фест');
  assert.equal((await driveCatalog(bucket,owner,null,'kmv')).sources[0].cards[0].title,'Пример kmv');
  for(const active_format of ['brew','fest']){
    const bar={...staff,role:'barista',active_format};
    await assert.rejects(driveCatalog(bucket,bar,null,'kitchen'),{status:403});
    assert.equal((await driveSearch(bucket,bar,new URLSearchParams({search:'Пример'}),true)).sections.kitchen.total,0);
    assert.deepEqual((await driveCatalog(bucket,bar,'kmv')).sources.map(s=>s.slot),['kmv']);
    await assert.rejects(refreshDrive(bucket,bar,'kitchen'),{status:403});
    assert.equal((await driveSearch(bucket,bar,new URLSearchParams({search:'Пример',area:'kitchen'}))).regions.kmv.total,0);
    const cook={...staff,role:'cook',active_format},chief={...cook,role:'kitchenChef'};
    await assert.rejects(driveCatalog(bucket,cook,null,'moscow'),{status:403});
    assert.equal((await driveSearch(bucket,cook,new URLSearchParams({search:'Пример'}),true)).sections.moscow.total,0);
    assert.deepEqual((await driveCatalog(bucket,cook,'kmv')).sources.map(s=>s.slot),['kitchen']);
    assert.equal((await driveSearch(bucket,cook,new URLSearchParams({search:'Пример',area:'bar'}))).regions.moscow.total,0);
    await assert.rejects(refreshDrive(bucket,cook,'kmv'),{status:403});
    assert.deepEqual((await driveCatalog(bucket,chief,'kmv')).sources.map(s=>s.slot),['kmv','kitchen']);
    for(const role of ['other','courier','techSpecialist']){
      const person={...staff,role,active_format};
      await assert.rejects(driveCatalog(bucket,person,'kmv'),{status:403});
      await assert.rejects(driveSearch(bucket,person,new URLSearchParams({search:'Пример'})),{status:403});
      for(const slot of ['kmv','moscow','kitchen'])await assert.rejects(refreshDrive(bucket,person,slot),{status:403});
    }
  }
  const saved=await driveCatalog(bucket,{...staff,active_format:'fest'},'moscow');
  assert.deepEqual(saved.sources.map(x=>x.slot),['moscow','kitchen']);
  for(const user of [{}, {...staff,staff_access:false}, {...staff,role:'assistant'}])await assert.rejects(driveCatalog(bucket,user,'kmv'),{status:403});
  await assert.rejects(connectionInfo(bucket,staff),{status:403});
  await assert.rejects(refreshDrive(bucket,staff,'kitchen'),{status:409});
  assert.equal((await driveSearch(bucket,staff,new URLSearchParams({search:'0,25',area:'kitchen'}))).regions.kmv.total,0);
  assert.equal(net.mock.callCount(),0);
});
test('catalog search matches only titles, including unordered words and ё across permitted sources without contacting Google',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-drive-search-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir),data=kit();
  data.sources.kitchen.cards=Array.from({length:7},(_,i)=>({section:'Меню',title:'Тёплый обед дня '+i,lines:['Шафран']}));
  data.sources.kmv.cards=[{section:'Напитки',title:'Тёплый чай дня',lines:['Шафран']}];
  await connectDrive(bucket,owner,data);
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network request');});
  const query=new URLSearchParams({search:'ДНЯ тепл'});
  const {sections}=await driveSearch(bucket,owner,query,true);
  assert.equal(sections.kitchen.total,7);assert.equal(sections.kitchen.matches.length,5);
  for(const search of ['шафран','напитки','меню','тепл шафран']){
    const result=await driveSearch(bucket,owner,new URLSearchParams({search}),true);
    assert(Object.values(result.sections).every(section=>section.total===0),search);
  }
  assert.equal(sections.kmv.matches[0].title,'Тёплый чай дня');assert.equal(sections.moscow.total,0);
  assert.equal((await driveSearch(bucket,{...staff,role:'cook'},query,true)).sections.kmv.total,0);
  for(const viewer of [staff,{...staff,role:'manager'},{...owner,is_owner:false}]){
    await assert.rejects(connectionInfo(bucket,viewer),{status:403});
    await assert.rejects(connectDrive(bucket,viewer,data),{status:403});
  }
  assert.equal(network.mock.callCount(),0);
});
test('concurrent reads share the saved catalog and recheck its ETag without downloading unchanged cards',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-catalog-cache-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const writer=localBucket(dir),bucket=localBucket(dir);
  const fixture=kit();
  await connectDrive(writer,owner,fixture);
  const get=t.mock.method(bucket,'get'),head=t.mock.method(bucket,'head');
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected external request');});
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const readers=()=>Promise.all(Array.from({length:12},(_,i)=>i%2?
    driveCatalog(bucket,staff,'kmv'):driveSearch(bucket,staff,new URLSearchParams({search:'Пример'}),true)));

  await assert.rejects(driveCatalog(bucket,{...staff,staff_access:false},'kmv'),{status:403});
  assert.equal(get.mock.callCount(),0);
  await readers();
  assert.deepEqual([get.mock.callCount(),head.mock.callCount()],[1,0]);
  now+=61000;
  await readers();
  await readers();
  assert.deepEqual([get.mock.callCount(),head.mock.callCount()],[1,1]);

  fixture.sources.kmv.cards[0].title='Новая карточка';
  fixture.sources.kmv.checkedAt=now;
  await connectDrive(writer,owner,fixture);
  now+=61000;
  const batch=await readers();
  assert.equal(batch[1].sources[0].cards[0].title,'Новая карточка');
  assert.equal(batch[0].sections.kmv.total,0);
  assert.deepEqual([get.mock.callCount(),head.mock.callCount()],[2,2]);

  now+=61000;
  head.mock.mockImplementationOnce(async()=>{throw Error('metadata unavailable');});
  get.mock.mockImplementationOnce(async()=>{throw Error('store unavailable');});
  const failed=await Promise.allSettled([driveCatalog(bucket,staff,'kmv'),driveCatalog(bucket,staff,'kmv')]);
  assert.ok(failed.every(result=>result.status==='rejected'&&result.reason.message==='store unavailable'));
  head.mock.mockImplementationOnce(async()=>{throw Error('metadata unavailable');});
  assert.equal((await driveCatalog(bucket,staff,'kmv')).sources[0].cards[0].title,'Новая карточка');
  assert.deepEqual([get.mock.callCount(),head.mock.callCount()],[4,4]);
  const key=get.mock.calls[0].arguments[0];
  await writer.delete(key);
  now+=61000;
  assert.deepEqual((await driveCatalog(bucket,staff,'kmv')).sources,[]);
  assert.equal(network.mock.callCount(),0);
});
test('a dish opens at its original sheet row or document heading; old offline copies never invent a position',async t=>{
  const rows=spreadsheetCards([[],['Первое блюдо','10 г'],['Продолжение'],[],['Второе блюдо','20 г']]);
  const sheet={slot:'kitchen',url:links.kitchen};
  assert.deepEqual(rows.map(card=>card.anchor),[2,5]);
  assert.equal(recipeSourceUrl(sheet,rows[1]),links.kitchen+'&range=A5');
  const second=recipeSourceUrl({...sheet,sheets:[{id:7},{id:0}]},{sheetId:0,row:35});
  assert.equal(new URL(second).searchParams.get('gid'),'0');
  assert.equal(new URL(second).hash,'#gid=0&range=A35');
  const heading=p('HEADING_2','Напиток');heading.paragraph.paragraphStyle.headingId='h.sample1';
  const [drink]=documentCards([heading,p('NORMAL_TEXT','Шаг 1')]);
  const doc={slot:'moscow',url:links.moscow};
  assert.equal(recipeSourceUrl(doc,drink),links.moscow+'#heading=h.sample1');
  assert.equal(recipeSourceUrl(sheet,{title:'Старая карточка'}),null);
  assert.equal(recipeSourceUrl(doc,{anchor:'https://example.invalid'}),null);
  const dir=await mkdtemp(path.join(tmpdir(),'desk-dish-position-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir),imported=kit();
  imported.sources.kitchen.cards=rows;imported.sources.moscow.cards=[drink];
  await connectDrive(bucket,owner,imported);
  const saved=await driveCatalog(localBucket(dir),owner,'moscow');
  assert.deepEqual(saved.sources.flatMap(s=>s.cards.map(c=>recipeSourceUrl(s,c))),[
    links.moscow+'#heading=h.sample1',links.kitchen+'&range=A2',links.kitchen+'&range=A5']);
  imported.sources.kitchen.cards[0].anchor='https://example.invalid';
  await assert.rejects(connectDrive(bucket,owner,imported),{status:400});
});
test('manual refresh uses a signed read-only assertion, coalesces presses, restricts the sheet and retains the last copy on errors',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-drive-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir);
  const keys=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  await connectDrive(bucket,owner,kit());
  await connectDrive(bucket,owner,{type:'service_account',client_email:'sample@fixture.iam.gserviceaccount.com',private_key:keys.privateKey,token_uri:'https://example.invalid/'});
  let tokens=0,sheets=0,release;
  const gate=new Promise(r=>{release=r;});
  const fetcher=async(url,options)=>{
    if(url==='https://oauth2.googleapis.com/token'){
      tokens++;
      const claims=JSON.parse(Buffer.from(options.body.get('assertion').split('.')[1],'base64url'));
      assert.ok(claims.scope.split(' ').every(s=>s.endsWith('.readonly')));
      return Response.json({access_token:'test-read-token'});
    }
    sheets++;
    const request=new URL(url),ranges=request.searchParams.getAll('ranges');
    assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.body,undefined);
    await gate;
    if(!ranges.length)return Response.json({sheets:[{properties:{sheetId:7,title:'Пример'}}]});
    if(request.pathname.endsWith('/values:batchGet')){
      assert.deepEqual(ranges,["'Пример'"]);
      return Response.json({valueRanges:[{range:"'Пример'!A1:B1",values:[['Обновление','4 мл']]}]});
    }
    assert.deepEqual(ranges,["'Пример'!A1:A1"]);
    return Response.json({sheets:[{properties:{sheetId:7,title:'Пример'},data:[{rowData:[{values:[{formattedValue:'Обновление'}]}]}]}]});
  };
  const one=refreshDrive(bucket,staff,'kitchen',fetcher),two=refreshDrive(bucket,staff,'kitchen',fetcher);
  release();const [a,b]=await Promise.all([one,two]);assert.deepEqual(a,b);assert.equal(tokens,1);assert.equal(sheets,3);
  await assert.rejects(refreshDrive(bucket,staff,'kitchen',async(url,opts)=>url.includes('oauth2.')?fetcher(url,opts):new Response(null,{status:403})),{status:502});
  await connectDrive(bucket,owner,kit());
  const restored=await driveCatalog(localBucket(dir),staff,'kmv');
  assert.equal(restored.sources[1].cards[0].lines[0],'4 мл');assert.ok(!JSON.stringify(restored).includes('PRIVATE KEY'));
});
test('large emoji styling counts whole emoji and leaves normal messages at text size',()=>{
  for(const emoji of ['🤝','👩🏽‍🍳','🇧🇷','1️⃣'])assert.match(emojiMessageSize(emoji),/emoji-single/);
  assert.equal(emojiMessageSize('☕ ❤️ 👏🏻'),' emoji-only');
  for(const text of ['кофе ☕','🙂🙂🙂🙂','@шеф ❤️','','5'])assert.equal(emojiMessageSize(text),'');
});

test('one kitchen in navigation and search, separate bar documents and compatible saved links',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-sections-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir),input=kit();
  const tab={id:7,title:'Меню'},second={id:0,title:'Архив'};
  const rows=[['Раздел'],['Пример'],['Мука, 10 г','Смешать'],['Подача: тёплой'],['Другой','2 мл']];
  const bold={bold:true,fontSize:12},heading={bold:true,fontSize:26};
  const menu=kitchenSheetCards(tab,rows,[heading,bold,{},bold,bold],true);
  assert.deepEqual(menu.map(card=>[card.title,card.lines,card.legacy]),[
    ['Пример',['Мука, 10 г','Смешать','Подача: тёплой'],[0,1]],['Другой',['2 мл'],[2]]
  ]);
  const archive=kitchenSheetCards(second,[['Пример архивный','5 г']],[bold]);
  const plain=kitchenSheetCards(second,[['Первая','10 г'],[],['Вторая','Вторая:'],['Мука, 5 г','Смешать']],[bold]);
  assert.deepEqual(plain.map(c=>[c.title,c.lines]),[['Первая',['10 г']],['Вторая',['Вторая:','Мука, 5 г','Смешать']]]);
  Object.assign(input.sources.kitchen,{sheets:[tab,second],cards:[...menu,...archive]});
  await connectDrive(bucket,owner,input);
  await connectDrive(bucket,{...owner,active_format:'fest'},input);
  assert.deepEqual((await connectionInfo(bucket,owner)).counts,{moscow:1,kmv:1,kitchen:3});
  for(const viewer of [staff,{...staff,active_format:'fest'}]){
    for(const slot of ['kitchen','moscow','kmv'])assert.deepEqual((await driveCatalog(bucket,viewer,null,slot)).sources.map(s=>s.slot),[slot]);
    const {sections}=await driveSearch(bucket,viewer,new URLSearchParams({search:'Пример',area:'kitchen'}),true);
    assert.deepEqual(Object.values(sections).map(g=>g.total).sort(),[0,0,2]);
    assert.deepEqual(sections.kitchen.matches.map(c=>c.id),['kitchen-7-2','kitchen-0-1']);
    assert.equal(sections.kitchen.matches[1].section,'Архив');
  }
  await assert.rejects(driveCatalog(bucket,{...staff,staff_access:false},null,'kitchen'),{status:403});
  assert.throws(()=>kitchenSheets([tab,tab],7));
  assert.throws(()=>kitchenSheets([second,tab],7));
  for(const path of ['kmv/kitchen-0','moscow/kitchen-7-2','kmv?area=kitchen'])assert.equal(parseRoute('#materials/recipes/'+path).region,'kitchen');
  assert.equal(parseRoute('#materials/recipes/kmv/kmv-0').region,'kmv');
  assert.equal(parseRoute('#materials/recipes/moscow/kitchen-0?q=test').q,'test');
  const old=kit();old.sources.kitchen.checkedAt=2;await connectDrive(bucket,owner,old);
  assert.equal((await driveCatalog(bucket,staff,null,'kitchen')).sources[0].sheets.length,2);
});

test('manual kitchen refresh reads only chosen tabs and maps reordered Google responses by sheet ID, atomically',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-workbook-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir),fixture=kit(),sheets=[{id:7,title:'Меню'},{id:0,title:'Архив'}];
  Object.assign(fixture.sources.kitchen,{sheets,cards:[]});
  await connectDrive(bucket,owner,fixture);
  const keys=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  await connectDrive(bucket,owner,{type:'service_account',client_email:'sample@fixture.iam.gserviceaccount.com',private_key:keys.privateKey});
  let failure='',reads=0;
  const live=[{id:7,title:"Меню O'Brien!"},{id:0,title:'A1'}];
  const quoted=["'Меню O''Brien!'","'A1'"];
  const get=async(url,opts)=>{
    if(url.includes('oauth2.'))return Response.json({access_token:'fixture'});
    const request=new URL(url),ranges=request.searchParams.getAll('ranges');
    assert.equal(opts.method,'GET');assert.equal(opts.body,undefined);
    assert.equal(opts.headers.Authorization,'Bearer fixture');
    assert.equal(request.origin,'https://sheets.googleapis.com');
    reads++;
    if(!ranges.length){
      assert.equal(request.searchParams.get('fields'),'sheets(properties(sheetId,title))');
      return Response.json({sheets:[...live,{id:5,title:'Другой лист'}].map(({id,title})=>({properties:{sheetId:id,title}}))});
    }
    if(request.pathname.endsWith('/values:batchGet')){
      assert.deepEqual(ranges,quoted);assert.equal(request.searchParams.get('valueRenderOption'),'FORMATTED_VALUE');
      if(failure==='scope')return Response.json({error:{details:[{reason:'ACCESS_TOKEN_SCOPE_INSUFFICIENT'}]}},{status:403});
      if(failure==='api')return Response.json({error:{errors:[{reason:'accessNotConfigured'}]}},{status:403});
      if(failure==='quota')return Response.json({error:{errors:[{reason:'userRateLimitExceeded'}]}},{status:403});
      if(failure==='missing')return Response.json({error:{code:404}},{status:404});
      const results=live.map(({id},i)=>({range:quoted[i]+'!A1:B2',values:[['Блюдо '+id],['10 г','Шаг 1']]}));
      return Response.json({valueRanges:failure==='partial-values'?results.slice(0,1):results.reverse()});
    }
    assert.equal(request.pathname,'/v4/spreadsheets/fixture_test_workbook');
    assert.deepEqual(ranges,quoted.map(q=>q+'!A1:A2'));
    return Response.json({sheets:(failure==='partial-styles'?live.slice(0,1):[...live].reverse()).map(({id,title})=>({
      properties:{sheetId:failure==='wrong-id'&&id===0?5:id,title},data:[{rowData:[
        {values:[{formattedValue:failure==='row-change'?'Изменено':'Блюдо '+id,effectiveFormat:{textFormat:{bold:true,fontSize:12}}}]},
        {values:[{formattedValue:'10 г'}]}
      ]}]
    }))});
  };
  const saved=await refreshDrive(bucket,staff,'kitchen',get);
  assert.deepEqual(saved.cards.map(c=>[c.title,c.section,c.lines]),[['Блюдо 7',live[0].title,['10 г','Шаг 1']],['Блюдо 0','A1',['10 г','Шаг 1']]]);
  assert.deepEqual(saved.sheets,live);assert.equal(reads,3);
  for(const [mode,message] of [['partial-values',/не все/],['partial-styles',/вкладки/],['wrong-id',/вкладки/],
    ['row-change',/Строки/],['scope',/техническую поддержку/],['api',/отключён API/],['quota',/число запросов/],['missing',/не найден/]]){
    failure=mode;
    await assert.rejects(refreshDrive(bucket,staff,'kitchen',get),error=>error.status===(mode==='quota'?503:502)&&message.test(error.message));
    assert.deepEqual((await driveCatalog(bucket,staff,null,'kitchen')).sources[0],saved);
  }
});

test('API recipes list titles and page saved content without leaking Google configuration or requesting a refresh',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-bot-recipes-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir),data=kit();
  data.sources.kmv.cards=Array.from({length:27},(_,index)=>({title:'Чашка '+index,section:'Бар',lines:['Ингредиент', 'А'.repeat(14000)]}));
  await connectDrive(bucket,owner,data);
  t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network call');});
  const first=await botRecipes(bucket,'brew',{section:'kmv',search:'чашка'},false);
  assert.equal(first.items.length,25);
  assert.equal(first.next,25);
  assert.equal((await botRecipes(bucket,'brew',{section:'kmv',offset:first.next},false)).items.length,2);
  assert.equal((await botRecipes(bucket,'brew',{section:'kmv',search:'Ингредиент'},false)).items.length,0);
  const args={section:'kmv',id:first.items[0].id};
  const page=await botRecipes(bucket,'brew',args,true),last=await botRecipes(bucket,'brew',{...args,offset:page.next},true);
  assert.equal(page.text+last.text,data.sources.kmv.cards[0].lines.join('\n'));
  assert.equal(last.next,null);
  assert(!JSON.stringify([first,page]).includes('docs.google.com'));
  await assert.rejects(botRecipes(bucket,'brew',{section:'kitchen',id:args.id},true),{status:404});
});

test('changed source content is saved before replacement and its private archive is available only to the owner',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desk-drive-history-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bucket=localBucket(dir),data=kit();
  await connectDrive(bucket,owner,data);
  const next=structuredClone(data);next.sources.kmv.checkedAt=2;next.sources.kmv.cards[0].title='Другая карточка';
  await connectDrive(bucket,owner,next);
  let {history}=await connectionInfo(bucket,owner);
  assert.equal(history.length,1);const {id}=history[0];
  assert.deepEqual(await (await archivedSource(bucket,owner,id)).json(),data.sources.kmv);
  await assert.rejects(archivedSource(bucket,staff,id),{status:403});
  await assert.rejects(archivedSource(bucket,{...owner,active_format:'fest'},id),{status:404});
  assert(!('history' in (await driveCatalog(bucket,staff,'kmv'))));
  next.sources.kmv.checkedAt=3;await connectDrive(bucket,owner,next);
  assert.equal((await connectionInfo(bucket,owner)).history.length,1);
});
