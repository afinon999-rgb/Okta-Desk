import assert from 'node:assert/strict';
import test from 'node:test';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {expenseLedger} from '../src/server/expenses.js';
import {expenseCategories,parseExpenseMessage,suggestExpenseCategory} from '../src/expense-categories.js';
import {defaultRoles} from '../src/roles.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';

const id=()=>crypto.randomUUID();
test('fare and taxi select transport while private car expenses remain distinct',()=>{
  for(const description of ['Такси до кафе','Проезд в аптеку','На автобусе','Проездной на метро','Оплата троллейбуса','Яндекс Go']) {
    assert.equal(suggestExpenseCategory(description),'transport',description);
    assert.equal(parseExpenseMessage(description+' 250 ₽').category,'transport',description);
  }
  for(const description of ['Бензин','Парковка автомобиля','Шиномонтаж']) assert.equal(suggestExpenseCategory(description),'car',description);
});

test('support 82 categories preserve stored ids and recognize the requested purchases',()=>{
  assert.equal(expenseCategories.car,'Авто');
  assert.equal(expenseCategories.pharmacy,'Врачи и аптека');
  assert.equal(expenseCategories.casino,'Казино');
  for(const description of ['Машина','Ремонт авто','Бензин для машины','Газ 95']) {
    assert.equal(suggestExpenseCategory(description),'car',description);
  }
  for(const description of ['Аптека','Приём врача','Доктор','Поликлиника','Стоматолог','Медицинский анализ']) {
    assert.equal(suggestExpenseCategory(description),'pharmacy',description);
  }
  for(const description of ['Казино','Casino']) assert.equal(suggestExpenseCategory(description),'casino',description);
  for(const description of ['Газета','Газировка']) assert.equal(suggestExpenseCategory(description),'other',description);
  assert.equal(parseExpenseMessage('Газ 1200 ₽').category,'home');
  assert.equal(parseExpenseMessage('Врач 1500 ₽').category,'pharmacy');
  assert.equal(parseExpenseMessage('Казино 2000 ₽').category,'casino');
});

const support92Cases = [
  ['Тюнинг','car'],['Оплата тюнинга','car'],['Ремонт двигателя','car'],
  ['Замена двигателя','car'],['Ремонт двигателей','car'],['Ремонт машины','car'],
  ['Бензин','car'],['Покер','casino'],['На покер','casino'],['В покер','casino'],
  ['Игра в покер','casino'],['Оплата покера','casino'],['ПОКЕР!','casino'],
  ['Ремонт квартиры','home'],['Ремонт','other'],['Ремонт телефона','other'],
  ['Покерфейс','other'],['Тюнингованный','other'],['Ремонт двигательного аппарата','other']
];

test('support 92 suggests existing car and casino categories without matching unrelated repairs or prefixes',()=>{
  for(const [description,expected] of support92Cases){
    assert.equal(suggestExpenseCategory(description),expected,description);
    assert.equal(parseExpenseMessage(description+' 250 ₽').category,expected,description);
  }
});

test('support 92 shared expenses agree for quick input and automatic editor while preserving manual choice',async t=>{
  const {ok,db}=await fixture(t);
  for(const [description,expected] of support92Cases){
    for(const fields of [{text:description+' 250 ₽'},{description,amount_kopecks:25000,category:'auto'}]){
      const entry={action:'add',id:id(),wallet:'shared:owner',day:'2026-11-15',...fields};
      await ok('owner','expenses',entry);
      assert.equal((await db.prepare('SELECT category FROM expense_entries WHERE id=?').bind(entry.id).first()).category,expected,description);
    }
  }
  const manual={action:'add',id:id(),wallet:'shared:owner',day:'2026-11-15',description:'Покер',amount_kopecks:25000,category:'leisure'};
  await ok('owner','expenses',manual);
  assert.equal((await db.prepare('SELECT category FROM expense_entries WHERE id=?').bind(manual.id).first()).category,'leisure');
});

async function fixture(t) {
  const db=database(),env={DB:db,TEAM_OWNER_EMAIL:'owner@desk.test'};
  t.after(()=>db.close());
  async function request(user,route,body) {
    const headers={};
    if(user) {headers['oai-authenticated-user-id']=user;headers['oai-authenticated-user-email']=user+'@desk.test';}
    if(body!==undefined)headers['Content-Type']='application/json';
    return handleApi(new Request('https://desk.test/api/'+route,{headers,method:body===undefined?'GET':'POST',body:JSON.stringify(body)}),env);
  }
  async function ok(...args){const res=await request(...args);assert.equal(res.status,200,await res.clone().text());return res.json();}
  for(const [user,format] of [['owner','brew'],['peer','fest'],['outsider','brew'],['pending','brew']]){
    await ok(user,'format/choose',{...registrationDetails(user+'@desk.test',format),format,role:'other'});
    if(user!=='pending')await approveFixture(db,user);
    await db.prepare('UPDATE members SET name=? WHERE id=?').bind(user==='peer'?'Ирина Петрова':user,user).run();
  }
  return {db,request,ok};
}

test('automatic retries preserve earlier selections without changing personal or shared totals',async t=>{
  const {ok,request,db}=await fixture(t);
  for(const w of (await ok('owner','expenses')).wallets){
    const entry={action:'add',id:id(),wallet:w.id,text:'Такси до кафе 150 ₽',day:'2026-11-15'};
    await ok('owner','expenses',entry);
    const ledger='expenses/ledger?month=2026-11&wallet='+encodeURIComponent(w.id);
    assert.deepEqual((await ok('owner',ledger)).categories,[{category:'transport',amount_kopecks:15000}]);
    await db.prepare("UPDATE expense_entries SET category='cafe' WHERE id=?").bind(entry.id).run();
    await ok('owner','expenses',entry);
    assert.deepEqual((await ok('owner',ledger)).categories,[{category:'cafe',amount_kopecks:15000}]);
    assert.equal((await request('owner','expenses',{...entry,category:'car'})).status,409);
  }
});

test('Russian expense messages use integer kopecks and reject ambiguous input',()=>{
  for(const [text,amount,category] of [
    ['АЗС — 2500 руб.',250000,'car'],['1\u202f250,50 ₽ продукты',125050,'groceries'],
    ['Аптека 850',85000,'pharmacy'],['кофе - 85,3',8530,'cafe'],['автобус 50р',5000,'transport'],
    ['Озон 1555 рублей',155500,'shops'],['Аптека 36,6 — 500 ₽',50000,'pharmacy'],
    ['2 кг яблок за 80 рублей',8000,'groceries'],['500 ремонт квартиры',50000,'home']
  ]){const entry=parseExpenseMessage(text);assert.ok(entry,text);assert.equal(entry.amount_kopecks,amount);assert.equal(entry.category,category);}
  for(const text of ['кофе','150','еда 0','кофе -80','- 80 кофе','аптека 400 и кофе 125','аптека 400₽ и кофе 125₽',
    'аптека 500 и кафе 125 ₽','аптека 10 руб. 50 коп.','2 шт хлеба',
    'пицца 100 EUR','бар 120.999','дом 2.5 млн','магазин 1000000000'])assert.equal(parseExpenseMessage(text),null,text);
  assert.equal(suggestExpenseCategory('Фестиваль'),'other');
});

test('personal and joint chat ledgers require consent and protect every page and total',async t=>{
  const {ok,request,db}=await fixture(t);
  const wallets=(await ok('owner','expenses')).wallets, personal=wallets.find(w=>w.scope==='personal').id, shared=wallets.find(w=>w.scope==='shared').id;
  const month='2026-11',ledger=wallet=>'expenses/ledger?month='+month+'&wallet='+encodeURIComponent(wallet);
  const note=(wallet,text,day='2026-11-15')=>({action:'add',wallet,id:id(),text,day});
  assert.equal((await ok('outsider','expenses')).wallets[0].id,'personal:outsider');
  assert.equal((await request(null,'expenses')).status,401);
  assert.equal((await request('pending','expenses')).status,403);
  assert.equal((await ok('outsider','state')).viewer.expense_access,true);
  await ok('owner','expenses',note(personal,'лекарства 125 ₽'));
  await ok('owner','expenses',note(shared,'кофе 100,50 ₽'));
  await ok('owner','expenses',note(shared,'АЗС 999','2026-12-01'));
  const invite={action:'invite',id:id(),member_id:'peer'};
  assert.equal((await request('owner','expenses',{...invite,member_id:'pending'})).status,404);
  const search=await ok('owner','expenses/people?q='+encodeURIComponent('ирина'));
  assert.deepEqual(search.items,[{id:'peer',name:'Ирина Петрова'}]);
  assert.deepEqual((await ok('peer','expenses/people?q=ow')).items,[{id:'owner',name:'owner'}]);
  await Promise.all([ok('owner','expenses',invite),ok('owner','expenses',invite)]);
  assert.equal((await request('outsider','expenses',{action:'revoke',id:invite.id})).status,404);
  assert.equal((await ok('peer','state')).viewer.expense_access,true);
  const inbox=await ok('peer','expenses');
  assert.equal(inbox.wallets[0].id,'personal:peer');
  assert.ok(!inbox.wallets.some(w=>w.id===shared));
  assert.equal(inbox.invitations[0].id,invite.id);
  assert.equal(inbox.invitations[0].wallet_id,shared);
  assert.equal((await request('peer',ledger(shared))).status,404);assert.equal((await request('peer','expenses',note(shared,'кафе 80'))).status,404);
  assert.equal((await request('outsider','expenses',{action:'accept',id:invite.id})).status,404);
  await ok('peer','expenses',{action:'accept',id:invite.id});
  const joint=(await ok('peer','expenses')).wallets;
  assert.equal(joint.find(w=>w.id===shared).can_manage,false);assert.equal(joint[0].id,'personal:peer');
  const mine=note(shared,'Продукты 0,10');const changed={...mine,category:'home'};
  await Promise.all([ok('peer','expenses',mine),ok('peer','expenses',mine)]);
  assert.equal((await request('peer','expenses',changed)).status,409);
  await ok('owner','expenses',{...note(shared,'магазин 10,02'),category:'car'});
  const summary=await ok('peer',ledger(shared));assert.equal(summary.total_kopecks,11062);
  assert.deepEqual(summary.categories,[{category:'cafe',amount_kopecks:10050},{category:'car',amount_kopecks:1002},{category:'groceries',amount_kopecks:10}]);
  assert.equal(summary.items.length,3);assert.equal(summary.items.find(r=>r.id===mine.id).author_name,'Ирина Петрова');
  assert.deepEqual(summary.members,[]);assert.deepEqual((await ok('owner',ledger(shared))).members.map(m=>m.status),['accepted']);
  assert.equal((await ok('owner',ledger(personal))).total_kopecks,12500);
  assert.equal((await request('peer',ledger(personal))).status,404);
  assert.equal((await request('peer','expenses',note(personal,'Аптека 80'))).status,404);
  assert.equal((await request('outsider',ledger(shared)+'&before=99')).status,404);
  const closed=await expenseLedger(db,{id:'peer',staff_access:true,role:'other'},new URLSearchParams({wallet:shared,month:'2026-12'}),Date.parse('2026-11-30T21:00:00Z'));
  assert.equal(closed.closed_month.month,'2026-11');assert.equal(closed.closed_month.total_kopecks,11062);
  const past=await expenseLedger(db,{id:'owner',is_owner:true,staff_access:true,role:'manager'},new URLSearchParams({wallet:shared,month}),Date.parse('2027-01-01T15:00:00Z'));
  assert.equal(past.closed_month.month,month);assert.equal(past.closed_month.total_kopecks,11062);
  const revoke={action:'revoke',id:invite.id};
  await ok('owner','expenses',revoke);await ok('owner','expenses',revoke);
  assert.equal((await request('peer','expenses',mine)).status,404);
  assert.equal((await request('peer',ledger(shared))).status,404);
  assert.equal((await ok('peer','state')).viewer.expense_access,true);
  assert.equal((await request('peer','expenses',{action:'accept',id:invite.id})).status,409);
  assert.equal((await request('owner','expenses',invite)).status,409);
  const again={...invite,id:id()};await ok('owner','expenses',again);
  await ok('peer','expenses',{action:'decline',id:again.id});
  assert.equal((await request('owner','expenses',invite)).status,409);
  const afterDecline=await ok('peer','expenses');
  assert.deepEqual(afterDecline.invitations,[]);assert.ok(!afterDecline.wallets.some(w=>w.id===shared));
});

test('every approved staff role can manage its own expenses in either format without an invitation',async t=>{
  const {db,ok,request}=await fixture(t);
  const ledger=user=>'expenses/ledger?month=2026-12&wallet=personal:'+user;
  for (const [user,other] of [['peer','outsider'],['outsider','peer']]) {
    const entry={action:'add',id:id(),wallet:'personal:'+user,day:'2026-12-03',text:'Автобус 90 ₽'};
    await ok(user,'expenses',entry);
    await ok(user,'expenses',entry);
    for (const role of [...Object.keys(defaultRoles),'custom-role']) {
      await db.prepare('UPDATE members SET role=?,role_confirmed=1 WHERE id=?').bind(role,user).run();
      assert.equal((await ok(user,'state')).viewer.expense_access,true,role);
      assert.equal((await ok(user,'expenses')).wallets[0].id,entry.wallet,role);
      await ok(user,'expenses',entry);
      assert.equal((await ok(user,ledger(user))).total_kopecks,9000,role);
    }
    for (const foreign of [other,'owner']) {
      assert.equal((await request(foreign,ledger(user)+'&before=999')).status,404);
      assert.equal((await request(foreign,'expenses',{...entry,id:id()})).status,404);
    }
  }
  await db.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='peer'").run();
  assert.equal((await ok('peer','state')).viewer.expense_access,false);
  assert.equal((await request('peer',ledger('peer'))).status,403);
  assert.equal((await request('pending',ledger('pending'))).status,403);
  await db.prepare("UPDATE members SET role='assistant' WHERE id='outsider'").run();
  assert.equal((await ok('outsider','state')).viewer.expense_access,false);
  assert.equal((await request('outsider','expenses')).status,403);
});

test('archived staff cannot use their previous personal budgets in Brew or Fest',async t=>{
  const {db,ok,request}=await fixture(t);
  for(const user of ['peer','outsider']){
    const entry={action:'add',id:id(),wallet:'personal:'+user,day:'2026-12-03',text:'Автобус 90 ₽'};
    await ok(user,'expenses',entry);
    await db.prepare("UPDATE members SET role='removed' WHERE id=?").bind(user).run();
    for(const route of ['state','expenses','expenses/ledger?month=2026-12&wallet='+entry.wallet]){
      assert.equal((await request(user,route)).status,401,route);
    }
    const blocked={...entry,id:id()};
    assert.equal((await request(user,'expenses',blocked)).status,401);
    assert.equal(await db.prepare('SELECT count(*) n FROM expense_entries WHERE id=?').bind(blocked.id).first('n'),0);
    assert.equal(await db.prepare('SELECT count(*) n FROM expense_entries WHERE id=?').bind(entry.id).first('n'),1);
  }
});

test('employees invite, accept and revoke only for their own shared budgets',async t=>{
  const {db,ok,request}=await fixture(t);
  const ledger=wallet=>'expenses/ledger?month=2026-12&wallet='+wallet;
  const post=wallet=>({action:'add',id:id(),wallet,day:'2026-12-03',text:'Автобус 70 ₽'});
  const invitations={};
  for (const host of ['peer','owner']) {
    const mine=(await ok(host,'expenses')).wallets;
    assert.deepEqual(mine.map(w=>[w.id,w.can_manage]),[['personal:'+host,true],['shared:'+host,true]]);
    invitations[host]={action:'invite',id:id(),member_id:'outsider'};
    await ok(host,'expenses',invitations[host]);
    await ok(host,'expenses',post('shared:'+host));
    assert.equal((await request('outsider',ledger('shared:'+host))).status,404);
    await ok('outsider','expenses',{action:'accept',id:invitations[host].id});
    await ok('outsider','expenses',post('shared:'+host));
    assert.equal((await ok(host,ledger('shared:'+host))).total_kopecks,14000);
  }
  const joined=await ok('outsider','expenses');
  assert.deepEqual(joined.wallets.filter(w=>!w.can_manage).map(w=>w.id).sort(),['shared:owner','shared:peer']);
  const revoke={action:'revoke',id:invitations.peer.id};
  for (const third of ['outsider','owner']) {
    assert.equal((await request(third,'expenses',revoke)).status,404);
    assert.equal((await request(third,ledger('personal:peer'))).status,404);
  }
  await ok('peer','expenses',revoke);
  assert.equal((await request('outsider',ledger('shared:peer'))).status,404);
  assert.equal((await request('outsider','expenses',post('shared:peer'))).status,404);
  assert.equal((await ok('outsider',ledger('shared:owner'))).total_kopecks,14000);
  assert.equal((await ok('peer',ledger('shared:peer'))).total_kopecks,14000);

  const again={action:'invite',id:id(),member_id:'outsider'};
  await ok('peer','expenses',again);
  await db.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='peer'").run();
  assert.deepEqual((await ok('outsider','expenses')).invitations,[]);
  assert.equal((await request('outsider','expenses',{action:'accept',id:again.id})).status,404);
  assert.equal((await request('peer','expenses',post('shared:peer'))).status,403);
});

test('support 82 categories work through the existing API without changing stored ids',async t=>{
  const {ok,db}=await fixture(t);
  const wallet='personal:owner',day='2026-11-15';
  const purchases=[
    {text:'Аптека 100 ₽',expected:'pharmacy'},
    {text:'Газ 120 ₽',expected:'home'},
    {text:'Казино 200 ₽',expected:'casino'},
    {description:'Приём врача',amount_kopecks:12500,category:'auto',expected:'pharmacy'},
    {description:'Развлечение',amount_kopecks:500,category:'casino',expected:'casino'}
  ];
  for(const purchase of purchases){
    const entry={action:'add',id:id(),wallet,day,...purchase};
    await ok('owner','expenses',entry);
    assert.equal((await db.prepare('SELECT category FROM expense_entries WHERE id=?').bind(entry.id).first()).category,purchase.expected);
  }
  const ledger=await ok('owner','expenses/ledger?month=2026-11&wallet='+encodeURIComponent(wallet));
  assert.equal(ledger.total_kopecks,55000);
  assert.equal(ledger.items.length,purchases.length);
  assert.deepEqual(Object.fromEntries(ledger.items.map(item=>[item.description,item.category])),{
    'Аптека':'pharmacy','Газ':'home','Казино':'casino','Приём врача':'pharmacy','Развлечение':'casino'
  });
});

test('authors can edit and delete expenses with atomic revisions without changing other entries',async t=>{
  const {db,ok,request}=await fixture(t);
  const shared='shared:owner',ledger=month=>'expenses/ledger?month='+month+'&wallet='+encodeURIComponent(shared);
  const invite={action:'invite',id:id(),member_id:'peer'};
  await ok('owner','expenses',invite);await ok('peer','expenses',{action:'accept',id:invite.id});
  const ownerEntry={action:'add',id:id(),wallet:shared,day:'2026-11-15',text:'Кофе 100 ₽'};
  const peerEntry={action:'add',id:id(),wallet:shared,day:'2026-11-16',text:'Продукты 80 ₽'};
  await ok('owner','expenses',ownerEntry);await ok('peer','expenses',peerEntry);
  let page=await ok('owner',ledger('2026-11'));
  const owned=page.items.find(item=>item.id===ownerEntry.id),foreign=page.items.find(item=>item.id===peerEntry.id);
  assert.equal(owned.revision,0);assert.equal(owned.author,'owner');assert.equal(foreign.author,'peer');
  assert.equal((await request('peer','expenses',{action:'edit',id:owned.id,wallet:shared,revision:0,text:'Чужой расход 1 ₽'})).status,403);
  assert.equal((await request('peer','expenses',{action:'delete',id:owned.id,wallet:shared,revision:0})).status,403);
  assert.equal((await request('owner','expenses',{action:'edit',id:owned.id,wallet:shared,revision:'0',text:'Аптека 240 ₽'})).status,409);
  await ok('owner','expenses',{action:'edit',id:owned.id,wallet:shared,revision:0,day:'2026-12-02',text:'Аптека 240 ₽'});
  page=await ok('owner',ledger('2026-12'));
  const edited=page.items.find(item=>item.id===owned.id);
  assert.equal(edited.amount_kopecks,24000);assert.equal(edited.description,'Аптека');assert.equal(edited.category,'pharmacy');
  assert.ok(edited.revision>0);assert.equal(page.total_kopecks,24000);
  assert.equal((await ok('owner',ledger('2026-11'))).total_kopecks,8000);
  assert.equal((await request('owner','expenses',{action:'edit',id:owned.id,wallet:shared,revision:0,text:'Кофе 120 ₽'})).status,409);
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM settings WHERE id LIKE 'expense-revision/%'").first()).count,1);
  assert.equal((await request('owner','expenses',{action:'delete',id:owned.id,wallet:shared,revision:0})).status,409);
  await ok('owner','expenses',{action:'delete',id:owned.id,wallet:shared,revision:edited.revision});
  assert.equal((await ok('owner',ledger('2026-12'))).total_kopecks,0);
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM settings WHERE id LIKE 'expense-revision/%'").first()).count,0);
  await ok('peer','expenses',{action:'edit',id:peerEntry.id,wallet:shared,revision:0,text:'Продукты 90 ₽'});
  await ok('owner','expenses',{action:'revoke',id:invite.id});
  assert.equal((await request('peer','expenses',{action:'delete',id:peerEntry.id,wallet:shared,revision:0})).status,404);
  assert.equal((await ok('owner',ledger('2026-11'))).total_kopecks,9000);
});

test('simultaneous edits of one expense allow only one revision',async t=>{
  const {ok,request}=await fixture(t);
  const entry={action:'add',id:id(),wallet:'personal:owner',day:'2026-11-15',text:'Кофе 100 ₽'};
  await ok('owner','expenses',entry);
  const results=await Promise.all([
    request('owner','expenses',{action:'edit',id:entry.id,wallet:entry.wallet,revision:0,text:'Чай 110 ₽'}),
    request('owner','expenses',{action:'edit',id:entry.id,wallet:entry.wallet,revision:0,text:'Какао 120 ₽'})
  ]);
  assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
  const page=await ok('owner','expenses/ledger?month=2026-11&wallet=personal%3Aowner');
  assert.equal(page.items.length,1);assert.ok([11000,12000].includes(page.total_kopecks));assert.ok(page.items[0].revision>0);
});

test('closed reports, pagination and retry isolation survive consent changes and account deletion',async t=>{
  const {ok,request,db}=await fixture(t);
  const wallet=(await ok('owner','expenses')).wallets.find(w=>w.scope==='shared').id;
  const where='expenses/ledger?wallet='+encodeURIComponent(wallet)+'&month=2026-11';
  const invite={action:'invite',id:id(),member_id:'peer'};
  await ok('owner','expenses',invite);
  const accept={action:'accept',id:invite.id};
  await ok('peer','expenses',accept);
  for(let i=0;i<55;i++)await ok('peer','expenses',{action:'add',id:id(),wallet,day:'2026-11-03',description:'Маркет',amount_kopecks:1,category:'shops'});
  const first=await ok('owner',where),second=await ok('peer',where+'&before='+first.next_before);
  assert.equal(first.items.length,50);assert.equal(second.items.length,5);assert.equal(second.next_before,null);
  assert.equal(new Set([...first.items,...second.items].map(item=>item.id)).size,55);
  assert.equal(first.total_kopecks,55);assert.equal(second.total_kopecks,55);
  assert.equal((await request('owner',where+'&before=bad')).status,400);
  assert.equal((await request('peer','expenses',{action:'add',id:id(),wallet,day:'2026-02-30',text:'Покупка 150 ₽'})).status,400);
  assert.equal((await request('owner','expenses',{action:'add',id:id(),wallet,amount_kopecks:1.5,description:'Молоко'})).status,400);
  assert.equal((await request('peer','expenses',{action:'add',id:id(),wallet,text:'кофе 100 и пирог 90'})).status,400);
  assert.equal((await request('peer','expenses',{action:'add',id:id(),wallet,text:'кофе 100',category:'new'})).status,400);
  assert.equal((await request('owner','expenses',{action:'add',id:id(),wallet,text:'чай 75',amount_kopecks:1})).status,400);
  await db.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='peer'").run();
  assert.equal((await request('peer',where)).status,403);assert.equal((await request('peer','expenses',{action:'add',id:id(),wallet,text:'чай 2'})).status,403);
  assert.equal((await ok('peer','state')).viewer.expense_access,false);
  await db.prepare("DELETE FROM board_entries WHERE author='peer' AND kind='staff-phone'").run();
  await db.prepare("DELETE FROM members WHERE id='peer'").run();
  const retained=await ok('owner',where);assert.equal(retained.total_kopecks,55);assert.deepEqual(retained.members,[]);
  assert.ok(retained.items.every(row=>row.author_name==='Удалённый участник'));
});

test('support 102 common purchases and explicit typos share conservative suggestions',()=>{
  const cases=[['Апетка','pharmacy'],['Апткеа у дома','pharmacy'],['Гемотест','pharmacy'],['Коффе','cafe'],['Каппучино','cafe'],['Додо пицца','cafe'],['Пяторочка','groceries'],['Кефир и творог','groceries'],['Макароны','groceries'],['Бенизн','car'],['Яндексго','transport'],['Вайлдберис','shops'],['Отопление','home'],['Бассейн','leisure'],['Непонятная покупка зюзя','other'],['Зюзя','other'],['Газета','other'],['Кофейный стол','other']];
  for(const [description,expected] of cases){
    assert.equal(suggestExpenseCategory(description),expected,description);
    assert.equal(parseExpenseMessage(description+' 850 ₽')?.category,expected,description);
  }
});

test('support 106 closed history crosses gaps and years with bounded pages and wallet ACL',async t=>{
  const {db,ok,request}=await fixture(t);
  const months=['2026-11','2026-09','2026-01','2025-12','2025-10','2025-08','2025-06','2025-04','2025-02','2024-12','2024-10','2024-08','2024-06','2024-04'];
  for(const scope of ['personal','shared']){
    for(const month of months)await ok('owner','expenses',{action:'add',id:id(),wallet:scope+':owner',day:month+'-15',description:'Синтетическая покупка',amount_kopecks:12300,category:'other'});
    const viewer={...(await ok('owner','state')).viewer,staff_access:true};
    const params=new URLSearchParams({wallet:scope+':owner',month:'2027-01'});
    const first=await expenseLedger(db,viewer,params,Date.parse('2026-12-31T21:30:00Z'));
    assert.equal(first.items.length,0);
    assert.equal(first.closed_month.month,'2026-12');assert.equal(first.closed_month.total_kopecks,0);
    assert.deepEqual(first.closed_months.map(x=>x.month),months.slice(0,12));
    assert.equal(first.next_history_before,months[11]);
    params.set('history_before',first.next_history_before);
    const second=await expenseLedger(db,viewer,params,Date.parse('2026-12-31T21:30:00Z'));
    assert.deepEqual(second.closed_months.map(x=>x.month),months.slice(12));assert.equal(second.next_history_before,null);
    assert.equal(second.closed_months[0].total_kopecks,12300);
    assert.equal((await request('outsider','expenses/ledger?'+params)).status,404);
  }
});

test('support 117 classifies explicit household, medical and pet purchases conservatively',()=>{
  for(const [text,category] of [['Газ','home'],['Оплата газа','home'],['Газ за квартиру','home'],['Коммуналка','home'],['Анализы','pharmacy'],['УЗИ','pharmacy'],['Такси на УЗИ','transport'],['Анализ крови','pharmacy'],['Корм для кошки','groceries'],['Собачий корм','groceries'],['Газ для машины','car'],['Газ 95','car'],['Анализ рынка','other'],['УЗИльщик','other'],['Кормушка','other'],['Газировка','other'],['Газета','other']])assert.equal(suggestExpenseCategory(text),category,text);
});

test('support 119 own shared visibility metadata is scoped and never hides access or data',async t=>{
  const {ok,db}=await fixture(t);
  let books=await ok('peer','expenses');
  assert.equal(books.wallets.find(w=>w.id==='shared:peer').has_activity,false);
  await ok('peer','expenses',{action:'add',id:id(),wallet:'shared:peer',day:'2026-11-15',text:'Газ 250 ₽'});
  books=await ok('peer','expenses');assert.equal(books.wallets.find(w=>w.id==='shared:peer').has_activity,true);
  const ledger=await ok('peer','expenses/ledger?month=2026-11&wallet=shared:peer');assert.equal(ledger.total_kopecks,25000);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM expense_entries WHERE owner_id='peer'").first()).n,1);
});
