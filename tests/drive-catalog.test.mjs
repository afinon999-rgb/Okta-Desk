import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localBucket} from '../scripts/local-bucket.mjs';
import {driveCatalog,driveSearch,connectDrive,connectionInfo,refreshDrive} from '../src/server/drive-catalog.js';
import {documentCards,spreadsheetCards,sourceLocation} from '../src/server/google-recipes.js';
import {recipeSourceUrl} from '../src/recipe-source.js';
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
  for(const active_format of ['brew','fest']){
    const bar={...staff,role:'barista',active_format};
    assert.deepEqual((await driveCatalog(bucket,bar,'kmv')).sources.map(s=>s.slot),['kmv']);
    await assert.rejects(refreshDrive(bucket,bar,'kitchen'),{status:403});
    assert.equal((await driveSearch(bucket,bar,new URLSearchParams({search:'Пример',area:'kitchen'}))).regions.kmv.total,0);
    const cook={...staff,role:'cook',active_format},chief={...cook,role:'kitchenChef'};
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
  assert.equal((await driveSearch(bucket,staff,new URLSearchParams({search:'0,25',area:'kitchen'}))).regions.kmv.total,1);
  assert.equal(net.mock.callCount(),0);
});
test('a dish opens at its original sheet row or document heading; old offline copies never invent a position',async t=>{
  const rows=spreadsheetCards([[],['Первое блюдо','10 г'],['Продолжение'],[],['Второе блюдо','20 г']]);
  const sheet={slot:'kitchen',url:links.kitchen};
  assert.deepEqual(rows.map(card=>card.anchor),[2,5]);
  assert.equal(recipeSourceUrl(sheet,rows[1]),links.kitchen+'&range=A5');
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
    sheets++;assert.equal(url,'https://sheets.googleapis.com/v4/spreadsheets/fixture_test_workbook/values:batchGetByDataFilter');
    assert.equal(options.redirect,'error');
    assert.deepEqual(JSON.parse(options.body).dataFilters,[{gridRange:{sheetId:7}}]);
    await gate;return Response.json({valueRanges:[{valueRange:{values:[['Обновление','4 мл']]}}]});
  };
  const one=refreshDrive(bucket,staff,'kitchen',fetcher),two=refreshDrive(bucket,staff,'kitchen',fetcher);
  release();const [a,b]=await Promise.all([one,two]);assert.deepEqual(a,b);assert.equal(tokens,1);assert.equal(sheets,1);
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
