import assert from 'node:assert/strict';
import test from 'node:test';
import {createECDH} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {pokerService,pokerRemovalStatements,pokerBlinds} from '../src/poker-service.js';
import {lastPokerReset,pokerDealerWindow,resetPokerPeriod} from '../src/poker-period.js';
import {cafeDay} from '../src/shared.js';
import {approveFixture} from './registration-fixture.mjs';

const origin='https://cafe.test',night=Date.parse('2026-11-20T20:59:40Z');
async function game(t,count=3,extraEnv={}){
  const db=database();t.after(()=>db.close());
  await db.prepare("UPDATE poker_calendar SET activated_on='2026-12-01'").run();
  const people=Array.from({length:count},(_,i)=>({id:'p'+i,name:'Игрок '+(i+1),active_format:'brew',staff_access:true,role:'barista'}));
  await db.batch(people.map(p=>db.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format) VALUES(?,?,?,?,'brew','brew')").bind(p.id,p.name,p.role,night)));
  async function request(i,now,cmd=null,id=null,send=fetch){
    const url=origin+'/api/poker'+(id===null?'':'?table='+id);
    const req=new Request(url,cmd?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(cmd)}:{});
    const result=await pokerService(req,{DB:db,...extraEnv},people[i],now,send);
    return {status:result.status,...await result.json()};
  }
  const send=(i,now,cmd)=>request(i,now,{requestId:crypto.randomUUID(),table:1,...cmd});
  async function total(){
    const wallets=await db.prepare('SELECT SUM(balance) AS sum FROM poker_wallets').first('sum');
    const {results:rows}=await db.prepare('SELECT state FROM poker_tables').all();
    return rows.map(r=>JSON.parse(r.state)).reduce((sum,s)=>{
      if(!s.hand||s.hand.street==='complete')return sum+s.seats.reduce((a,p)=>a+p.stack,0);
      return sum+s.hand.pot+s.hand.players.reduce((a,p)=>a+p.stack,0)+s.seats.reduce((a,seat)=>a+(s.hand.players.some(p=>p.id===seat.id)?0:seat.stack),0);
    },wallets||0);
  }
  return {db,people,request,send,total};
}
test('Moscow wallet, three tables, concurrent joins and retries conserve virtual chips',async t=>{
  const {request,send,total}=await game(t,12);
  const lobby=await request(0,night);assert.equal(lobby.wallet,1500);assert.equal(lobby.lastDailyDay,'2026-11-20');assert.equal(lobby.tables.length,3);
  const [a,b]=await Promise.all([send(0,night,{command:'join'}),send(0,night,{command:'join',table:2})]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  const occupied=(await request(0,night)).myTable;
  await send(0,night,{command:'leave',table:occupied});
  const joins=await Promise.all(Array.from({length:11},(_,i)=>send(i,night+1,{command:'join'})));
  assert.equal(joins.filter(j=>j.status===200).length,10);assert.equal(joins.filter(j=>j.status===409).length,1);
  const result=await request(11,night+2,null,1);
  assert.equal(result.table.players.length,10);assert.equal(result.table.phase,'preflop');assert.equal(result.table.players.filter(p=>p.waiting).length,8);
  assert(!('deck' in result.table));assert(result.table.players.every(p=>!p.hole));assert.equal(result.table.legal,null);
  const actor=result.table.players.find(p=>p.seat===result.table.actorSeat),who=Number(actor.id.slice(1));
  const own=await request(who,night+3,null,1);assert.equal(own.table.players.filter(p=>p.hole).length,1);assert(own.table.legal);
  assert(!JSON.stringify(result).includes('"state"'));assert.equal(await total(),12*1500);
  const action={command:'act',action:'call',requestId:crypto.randomUUID(),table:1,handId:own.table.handId,revision:own.table.revision};
  const duplicate=await Promise.all([request(who,night+4,action),request(who,night+4,action)]);
  assert(duplicate.every(r=>r.status===200));assert.equal(duplicate[0].table.pot,duplicate[1].table.pot);
  const stale=await request(who,night+5,{...action,requestId:crypto.randomUUID()});assert.equal(stale.status,409);
  assert.equal(await total(),12*1500);
  const next=await Promise.all(Array.from({length:4},()=>request(who,night+25000)));
  assert(next.every(l=>l.lastDailyDay==='2026-11-21'&&l.wallet===1500));assert.equal(await total(),13*1500);
});
test('turn expiry, private hands, pending cashouts, idle seats and reconnect are settled once',async t=>{
  const {request,send,total}=await game(t);
  const start=night-10000;
  await send(0,start,{command:'join'});await send(1,start,{command:'join'});
  const mine=await request(0,start,null,1);const spectator=await request(2,start,null,1);
  assert.deepEqual(mine.table.players[0].hole,(await request(0,start+1,null,1)).table.players[0].hole);
  assert(!spectator.table.players.some(p=>p.hole));assert.equal(mine.table.deadline,start+17000);
  const moved=await request(1,start+17000,null,1);assert.equal(moved.table.phase,'complete');assert.equal(moved.table.ranks&&Object.keys(moved.table.ranks).length,0);
  assert.equal(moved.table.players.filter(p=>p.hole).length,1);assert.equal(await total(),4500);
  const again=await request(0,start+22000,null,1);assert.notEqual(again.table.handId,mine.table.handId);
  const actor=again.table.players.find(p=>p.seat===again.table.actorSeat);const other=again.table.players.find(p=>p.seat!==again.table.actorSeat);
  const ai=Number(actor.id.slice(1)),oi=Number(other.id.slice(1));
  const first=await send(ai,start+22100,{command:'act',action:'allin',revision:again.table.revision,handId:again.table.handId});
  assert.equal(first.status,200);const pending=await send(ai,start+22200,{command:'leave'});assert.equal(pending.myTable,1);
  assert(pending.table.players.find(p=>p.id===actor.id).leaving);
  const settled=await send(oi,start+22300,{command:'act',action:'call',revision:pending.table.revision,handId:pending.table.handId});
  assert.equal(settled.status,200);assert.equal(settled.table.phase,'complete');assert.equal(settled.table.board.length,5);assert(settled.table.payouts.length>0);assert.equal(settled.table.showdown.length,2);assert(settled.table.showdown.every(p=>p.hole.length===2));
  assert.equal((await request(ai,start+22400)).myTable,null);assert.equal(await total(),4500);
  await request(2,night+130000);
  assert.equal((await request(2,night+130001)).tables[0].seated,0);
  // Only the returning member received a new grant after Moscow midnight.
  assert.equal(await total(),6000);
});
test('illegal actions, table ids and oversized input are rejected without losing chips',async t=>{
  const {request,send,total,people,db}=await game(t,2);
  assert.equal((await request(0,night,null,4)).status,404);
  await send(0,night,{command:'join'});const r=await send(1,night,{command:'join'});
  const actor=Number(r.table.players.find(x=>x.seat===r.table.actorSeat).id.slice(1));
  const action={command:'act',handId:r.table.handId,revision:r.table.revision,action:'raise',amount:2000};
  assert.equal((await send(actor,night+1,action)).status,400);
  assert.equal((await send(1-actor,night+1,action)).status,409);
  assert.equal((await send(actor,night+2,{...action,amount:-10})).status,400);
  assert.equal((await send(0,night+2,{command:'join',table:3})).status,409);
  assert.equal((await request(0,night,null,1)).table.revision,r.table.revision);
  assert.equal(await total(),3000);
  const big=new Request(origin+'/api/poker',{method:'POST',body:' '.repeat(2500),headers:{'content-type':'application/json'}});
  assert.equal((await pokerService(big,{DB:db},people[0],night)).status,413);
  assert.equal((await pokerService(new Request(origin+'/api/poker'),{DB:db},{...people[0],active_format:'fest',staff_access:false},night)).status,403);
});
test('daily chips accumulate after enrollment during missed Moscow calendar days, once despite simultaneous reconnects',async t=>{
  const {request}=await game(t,2);
  const first=Date.parse('2026-11-01T20:59:59Z'),later=Date.parse('2026-11-03T21:00:00Z');
  assert.equal((await request(0,first)).wallet,1500);
  const visits=await Promise.all(Array.from({length:8},(_,i)=>request(0,later,null,i%2?2:null)));
  assert(visits.every(r=>r.status===200&&r.wallet===6000&&r.lastDailyDay==='2026-11-04'));
  assert.equal((await request(0,later+1000)).wallet,6000);
  assert.equal((await request(0,later-1000)).wallet,6000);
  assert.equal((await request(1,later)).wallet,1500);
});

test('half-month resets follow Moscow days including leap February, the 30th, and a change of year',()=>{
  const expected=[
    ['2027-01-01','2026-12-30'],['2026-12-15','2026-12-15'],['2026-12-31','2026-12-30'],
    ['2027-02-27','2027-02-15'],['2027-02-28','2027-02-28'],['2027-03-01','2027-02-28'],
    ['2028-02-28','2028-02-15'],['2028-02-29','2028-02-29'],['2028-03-01','2028-02-29'],
  ];
  for(const [day,boundary] of expected)assert.equal(lastPokerReset(day),boundary,day);
  for(const target of ['2026-12-15','2026-12-30','2027-02-28','2028-02-29']){
    const midnight=Date.parse(target+'T00:00:00+03:00'),start=midnight-900000;
    assert.deepEqual(pokerDealerWindow(start-1),{breakAt:start,resumesAt:midnight,paused:false});
    assert.equal(pokerDealerWindow(start).paused,true);
    assert.equal(pokerDealerWindow(midnight-1).paused,true);
    assert.equal(pokerDealerWindow(midnight).paused,false);
  }
});

test('the reset intermission blocks table commands and training, then clears wallets and live stakes exactly once',async t=>{
  const {db,request,send,total}=await game(t,6);
  const midnight=Date.parse('2026-12-15T00:00:00+03:00'),pause=midnight-900000;
  await db.prepare("UPDATE poker_calendar SET activated_on='2026-12-01'").run();
  await send(0,pause-3000,{command:'join'});await send(1,pause-2900,{command:'join'});
  const ended=(await request(0,pause-2800,null,1)).table;
  const actor=ended.players.find(p=>p.seat===ended.actorSeat);
  await send(Number(actor.id.slice(1)),pause-2700,{command:'act',action:'fold',handId:ended.handId,revision:ended.revision});
  await send(2,pause-1500,{command:'join',table:2});await send(3,pause-1400,{command:'join',table:2});
  await send(4,pause-1200,{command:'practice',table:3});
  const stakes=await total();
  assert(stakes>0);assert.equal((await request(3,pause-1,null,2)).paused,false);
  const lastResults=await db.prepare('SELECT * FROM poker_achievement_days ORDER BY member_id').all();
  assert(lastResults.results.length>0);
  for(const now of [pause,midnight-1]){
    for(const result of [await request(0,now),await request(0,now,null,1)]){
      assert.equal(result.paused,true);assert.equal(result.message,'Дилер отошел в туалет');
      assert.equal(result.resumesAt,midnight);assert.equal(result.table,undefined);
    }
    for(const command of ['join','leave','act','practice','stopPractice']){
      const result=await send(4,now,{command,table:3});assert.equal(result.status,423);
    }
    assert.equal(await total(),stakes);
  }
  await Promise.all([resetPokerPeriod(db,midnight),request(5,midnight),request(0,midnight,null,1)]);
  assert.equal(await total(),0);
  assert.equal((await request(5,midnight)).wallet,0);
  const fresh=(await request(0,midnight,null,1)).table;
  assert.deepEqual(fresh.players,[]);assert.equal(fresh.previousHand.handId,ended.handId);
  assert.equal((await request(2,midnight,null,2)).table.handId,null);
  assert.equal((await request(4,midnight,null,3)).table.practice,false);
  assert.deepEqual(await db.prepare('SELECT * FROM poker_achievement_days ORDER BY member_id').all(),lastResults);
  assert.equal((await send(2,midnight,{command:'join'})).status,409);
  assert.equal((await request(2,pause-1,null,2)).status,409);
  const next=midnight+86400000;
  await Promise.all([request(0,next),request(0,next,null,1)]);
  assert.equal((await request(0,next)).wallet,1500);
  const missed=Date.parse('2027-03-02T09:00:00+03:00');
  assert.equal((await request(2,missed)).wallet,3000);
  assert.equal(await db.prepare('SELECT reset_on FROM poker_calendar').first('reset_on'),'2027-02-28');
});

test('installing between periods preserves existing balances until the first scheduled reset',async t=>{
  const {db,request}=await game(t,1);
  await db.prepare("UPDATE poker_calendar SET activated_on='2026-12-02'").run();
  await db.prepare("INSERT INTO poker_wallets(member_id,balance,daily_day) VALUES('p0',4200,'2026-12-02')").run();
  assert.equal((await request(0,Date.parse('2026-12-02T16:00:00+03:00'))).wallet,4200);
  assert.equal((await request(0,Date.parse('2026-12-15T00:00:00+03:00'))).wallet,0);
});
test('when a three-handed dealer leaves, the previous big blind moves to the button heads-up',async t=>{
  const {request,send}=await game(t);
  for(let i=0;i<3;i++)await send(i,night,{command:'join'});
  async function foldActor(table,at){
    const actor=table.players.find(p=>p.seat===table.actorSeat);
    const r=await send(Number(actor.id.slice(1)),at,{command:'act',action:'fold',handId:table.handId,revision:table.revision});
    assert.equal(r.status,200);return r.table;
  }
  await foldActor((await request(0,night,null,1)).table,night+1);
  const three=(await request(0,night+5000,null,1)).table;
  const dealer=three.players.find(p=>p.seat===three.dealerSeat);
  const remaining=await send(Number(dealer.id.slice(1)),night+5001,{command:'leave'});
  const end=await foldActor(remaining.table,night+5002);assert.equal(end.phase,'complete');
  const headsUp=(await request(0,night+10000,null,1)).table;
  assert.equal(headsUp.players.length,2);assert.equal(headsUp.dealerSeat,three.bigSeat);
  assert.notEqual(headsUp.bigSeat,three.bigSeat);
});
test('private octopus practice is free with an empty wallet and never reserves a real seat',async t=>{
  const {db,request,send,total}=await game(t);
  await request(0,night);await db.prepare('UPDATE poker_wallets SET balance=0 WHERE member_id=?').bind('p0').run();
  const open=await send(0,night,{command:'practice'});
  assert.equal(open.status,200);assert.equal(open.wallet,0);assert.equal(open.myTable,null);
  assert(open.table.practice&&open.table.legal);assert.equal(open.table.players.filter(p=>p.bot).length,1);
  assert.deepEqual(open.table.players.filter(p=>p.hole).map(p=>p.id),['p0']);
  assert(!('deck' in open.table));assert.equal((await request(0,night)).myPracticeTable,1);
  const outsider=await request(1,night,null,1);
  assert.equal(outsider.table.phase,'waiting');assert.equal(outsider.table.practice,false);assert.deepEqual(outsider.table.players,[]);
  assert.equal(outsider.table.practiceAvailable,false);
  const lobby=await request(1,night);assert.equal(lobby.tables[0].seated,0);assert.equal(lobby.tables[0].practiceAvailable,false);
  const joined=await send(1,night+1,{command:'join'});
  assert.equal(joined.table.phase,'waiting');assert.equal(joined.table.players.length,1);
  const interrupted=await request(0,night+2,null,1);assert(!interrupted.table.practice);assert.equal(interrupted.myTable,null);
  const stale=await send(0,night+2,{command:'act',action:'allin',revision:open.table.revision,handId:open.table.handId});
  assert([403,409].includes(stale.status));assert.equal((await request(0,night+3)).wallet,0);assert.equal(await total(),1500);
});
test('octopus decisions, folded and showdown hands, timeout and training cashout use no wallet chips',async t=>{
  const {request,send,total}=await game(t);
  let at=Date.parse('2026-11-20T13:00:00Z');
  const training=await send(0,at,{command:'practice'});let table=training.table;
  for(let turn=0;turn<100&&table.phase!=='complete';turn++){
    if(table.actorSeat===0){
      assert(table.legal);
      const r=await send(0,++at,{command:'act',action:table.legal.canCheck?'check':'call',revision:table.revision,handId:table.handId});
      assert.equal(r.status,200);table=r.table;
    }else{
      assert.equal(table.legal,null);assert(!table.players.find(p=>p.bot).hole);
      at=table.deadline;table=(await request(0,at,null,1)).table;
    }
  }
  assert.equal(table.phase,'complete');assert.equal(table.board.length,5);assert.equal(table.showdown.length,2);
  assert.equal(table.players.reduce((sum,p)=>sum+p.stack,0),3000);assert.equal(await total(),1500);
  await send(0,++at,{command:'stopPractice'});
  const second=await send(0,++at,{command:'practice'});assert.equal(second.table.pot,30);
  const folded=await request(0,second.table.deadline,null,1);assert.equal(folded.table.phase,'complete');assert.equal(folded.table.showdown.length,0);
  assert(!folded.table.players.find(p=>p.bot).hole);
  const left=await send(0,second.table.deadline+1,{command:'leave'});assert.equal(left.table.practice,false);assert.equal(left.wallet,1500);
});
test('a colleague gets a real opponent immediately even after training all-in; concurrent starts and stale turns stay isolated',async t=>{
  const {request,send,total}=await game(t);
  await send(0,night,{command:'join'});
  const starts=await Promise.all([send(0,night,{command:'practice'}),send(0,night,{command:'practice',table:2})]);
  assert.deepEqual(starts.map(s=>s.status).sort(),[200,409]);
  const reservation=(await request(0,night)).myPracticeTable;
  if(reservation!==1){await send(0,night,{command:'stopPractice',table:reservation});await send(0,night,{command:'practice'});}
  const solo=(await request(0,night,null,1)).table;assert(solo.practice);
  const [allin,arrival]=await Promise.all([send(0,night+1,{command:'act',action:'allin',revision:solo.revision,handId:solo.handId}),send(1,night+1,{command:'join'})]);
  assert([200,409].includes(allin.status));assert.equal(arrival.status,200);
  const live=await request(0,night+2,null,1);
  assert(!live.table.practice);assert.equal(live.table.phase,'preflop');assert.equal(live.table.pot,120);assert.deepEqual(live.table.blinds,[40,80]);
  assert.deepEqual(live.table.players.map(p=>p.id),['p0','p1']);assert(live.table.players.every(p=>p.stack+p.streetBet===1500));
  assert.notEqual(live.table.handId,solo.handId);
  assert.equal((await send(0,night+3,{command:'act',action:'allin',revision:solo.revision,handId:solo.handId})).status,409);
  assert.equal(await total(),3000);
});
test('inactive solo practice frees the table and does not prevent later practice at another table',async t=>{
  const {request,send}=await game(t);
  await send(0,night,{command:'practice'});
  assert.equal((await request(0,night,null,2)).table.practiceAvailable,false);
  const other=await send(0,night+91000,{command:'practice',table:2});
  assert.equal(other.status,200);assert.equal((await request(0,night+91001)).myPracticeTable,2);
  assert.equal((await request(1,night+91001,null,1)).table.practiceAvailable,true);
});

test('one committed action survives simultaneous retries and reconnect; only public history follows a completed live hand',async t=>{
  const {request,send,db}=await game(t);
  await send(0,night,{command:'join'});const first=(await send(1,night,{command:'join'})).table;
  const cmd={command:'act',action:'raise',amount:160,revision:first.revision,handId:first.handId};
  const requestId=crypto.randomUUID();
  const result=await Promise.all([send(0,night+1,{...cmd,requestId}),send(0,night+1,{...cmd,requestId})]);
  for(const r of result){
    assert.equal(r.status,200);assert.equal(r.table.actions.length,3);
    assert.deepEqual(r.table.actions.at(-1),{seq:3,street:'preflop',seat:0,name:'Игрок 1',action:'raise',amount:120,total:160,allIn:false,wager:'raise',reason:'turn',at:night+1});
  }
  assert.equal((await send(0,night+2,cmd)).status,409);
  const watch=(await request(2,night+2,null,1)).table;
  assert.deepEqual(watch.actions,result[0].table.actions);assert.equal(watch.turnMs,17000);
  const completed=(await request(2,watch.deadline,null,1)).table;
  assert.equal(completed.actions.at(-1).action,'fold');assert.equal(completed.actions.at(-1).reason,'timeout');
  const next=(await request(2,completed.deadline,null,1)).table;
  assert.notEqual(next.handId,first.handId);assert.equal(next.previousHand.handId,first.handId);
  assert.deepEqual(completed.winningHands,[]);assert.deepEqual(next.previousHand.winningHands,[]);
  assert.deepEqual(next.previousHand.actions,completed.actions);assert.equal(next.previousHand.payouts[0].seat,0);
  assert.equal(next.previousHand.outcome,'uncontested');
  assert.equal(next.previousHand.payouts[0].name,completed.payouts[0].name);
  assert.equal(next.previousHand.payouts[0].amount,completed.payouts[0].amount);
  assert.equal(next.previousHand.payouts[0].own,undefined);
  const winner=(await request(0,completed.deadline+1,null,1)).table.previousHand;
  assert.deepEqual(winner.payouts,[{...next.previousHand.payouts[0],own:true}]);
  assert(!JSON.stringify(winner).includes('"id"'));
  const raw=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state')).previousHand;
  assert(!JSON.stringify(raw).match(/"(deck|hole|board|ranks)"/));
  assert(!JSON.stringify(next.previousHand).match(/"(id|deck|hole|board|ranks)"/));
});

test('existing live and training turns gain seven seconds exactly once, with no fabricated history or cross-player practice logs',async t=>{
  const {request,send,db}=await game(t);
  await send(0,night,{command:'join'});await send(1,night,{command:'join'});
  const solo=(await send(2,night,{command:'practice',table:2})).table;
  assert.equal(solo.turnMs,17000);assert.equal(solo.deadline,night+17000);
  assert.equal(solo.actions[1].name,'Осьминог');
  for(const table of [1,2]){
    const state=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=?').bind(table).first('state'));
    const hand=table===1?state.hand:state.practice.hand;
    delete hand.turnMs;delete hand.actions;hand.deadline=night+10000;
    await db.prepare('UPDATE poker_tables SET state=?,due_at=? WHERE id=?').bind(JSON.stringify(state),night+10000,table).run();
    for(const stamp of [10001,16000]){
      const visible=(await request(table===1?0:2,night+stamp,null,table)).table;
      assert.equal(visible.phase,'preflop');assert.equal(visible.deadline,night+17000);assert.deepEqual(visible.actions,[]);
    }
    const gone=(await request(table===1?0:2,night+17000,null,table)).table;
    assert.equal(gone.phase,'complete');assert.equal(gone.actions.length,1);assert.equal(gone.actions[0].reason,'timeout');
  }
  const next=(await request(2,night+22000,null,2)).table;
  assert.equal(next.previousHand.handId,solo.handId);assert.equal(next.previousHand.actions[0].action,'fold');
  const outsider=(await request(0,night+22000,null,2)).table;
  assert.equal(outsider.phase,'waiting');assert.deepEqual(outsider.actions,[]);assert.equal(outsider.previousHand,null);
});

test('old history exposes provable labels without inferring an all-in raise or a full blind from the current stack',async t=>{
  const {request,send,db}=await game(t);
  await send(0,night,{command:'join'});await send(1,night,{command:'join'});
  const state=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  const sample=(seq,action,amount)=>({seq,seat:0,street:'preflop',action,amount,total:amount,at:night,reason:action.endsWith('Blind')?'blind':'turn'});
  const old=[sample(1,'smallBlind',10),sample(2,'bigBlind',8),sample(3,'raise',50),sample(4,'allin',100)];
  state.previousHand={handId:'before-metadata',actions:old,players:[{id:'p0',seat:0,name:'Игрок 1'}],payouts:[]};
  await db.prepare('UPDATE poker_tables SET state=? WHERE id=1').bind(JSON.stringify(state)).run();
  const prior=(await request(2,night+1,null,1)).table.previousHand.actions;
  assert.deepEqual(prior.map(e=>[e.action,e.wager,e.allIn]),[['smallBlind',null,null],['bigBlind',null,true],['raise','raise',false],['allin',null,true]]);
  assert.deepEqual(prior.map(e=>e.seq),[1,2,3,4]);
});

test('player and octopus share the same public all-in bet and call metadata in training',async t=>{
  const {request,send,db}=await game(t);
  await send(0,night,{command:'practice'});
  const state=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  const h=state.practice.hand;
  // A royal flush on the board guarantees a call by the dealer without
  // overriding its decision logic or exposing either player's hole cards.
  h.street='river';h.board=['Ac','Kc','Qc','Jc','Tc'];h.bet=0;h.pot=40;
  h.players.forEach((p,i)=>{
    p.hole=i?['4h','5h']:['2d','3d'];p.stack=1480;p.streetBet=0;p.contribution=20;p.actedAt=null;
  });
  h.dealerSeat=1;
  await db.prepare('UPDATE poker_tables SET state=? WHERE id=1').bind(JSON.stringify(state)).run();
  const open=(await request(0,night+1,null,1)).table;
  const paid=(await send(0,night+2,{command:'act',action:'allin',handId:open.handId,revision:open.revision})).table;
  assert(paid.actions.at(-1).allIn);assert.equal(paid.actions.at(-1).wager,'bet');
  assert(!paid.players.find(p=>p.bot).hole);
  const done=(await request(0,night+2000,null,1)).table;
  assert.equal(done.phase,'complete');
  assert.equal(done.outcome,'split');
  assert.deepEqual(done.actions.slice(-2).map(e=>[e.name,e.action,e.wager,e.allIn,e.amount]),[
    ['Игрок 1','allin','bet',true,1480],['Осьминог','allin','call',true,1480]
  ]);
  assert(!JSON.stringify(done.actions).match(/"(deck|hole|board|id|ranks)"/));
  assert.deepEqual((await request(1,night+2001,null,1)).table.actions,[]);
  const resumed=(await request(0,done.deadline,null,1)).table;
  assert.deepEqual(resumed.previousHand.payouts.map(p=>[p.name,p.amount,p.rank]).sort(),[
    ['Игрок 1',1500,done.showdown[0].rank],['Осьминог',1500,done.showdown[1].rank]
  ].sort());
  assert.deepEqual(resumed.previousHand.payouts.filter(p=>p.own).map(p=>p.name),['Игрок 1']);
});

test('a terminal practice win stays on the empty table for its owner and is cleared on removal',async t=>{
  const {request,send,db}=await game(t);
  await send(0,night,{command:'practice'});
  const state=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  const hand=state.practice.hand;
  hand.street='river';hand.board=['Ac','Kc','Qc','Jc','2d'];hand.bet=0;hand.pot=40;
  hand.players.forEach((p,i)=>{
    p.hole=i?['Tc','3h']:['2h','3s'];p.stack=1480;p.streetBet=0;p.contribution=20;p.actedAt=null;
  });
  hand.dealerSeat=1;
  await db.prepare('UPDATE poker_tables SET state=? WHERE id=1').bind(JSON.stringify(state)).run();
  const current=(await request(0,night+1,null,1)).table;
  await send(0,night+2,{command:'act',action:'allin',handId:current.handId,revision:current.revision});
  const completed=(await request(0,night+2000,null,1)).table;
  assert.equal(completed.phase,'complete');assert.equal(completed.outcome,'showdown');
  assert.deepEqual(completed.winningHands,[{seat:1,rank:'Роял-флеш',cards:['Ac','Kc','Qc','Jc','Tc'],pots:[{index:0,amount:3000}]}]);
  assert.deepEqual((await request(1,night+2001,null,1)).table.winningHands,[]);
  assert.deepEqual(completed.payouts.map(p=>[p.name,p.amount]),[['Осьминог',3000]]);
  const end=(await request(0,completed.deadline,null,1)).table;
  assert.equal(end.practice,false);assert.equal(end.phase,'waiting');
  assert(end.practiceFinished);
  assert.equal(end.previousHand.handId,completed.handId);assert.equal(end.previousHand.outcome,'showdown');
  assert.deepEqual(end.previousHand.winningHands,completed.winningHands);
  assert.deepEqual(end.previousHand.payouts,[{seat:1,name:'Осьминог',amount:3000,rank:completed.ranks['poker-octopus']}]);
  assert.deepEqual(end.previousHand.actions,completed.actions);
  assert(!JSON.stringify(end.previousHand).match(/"(id|deck|hole|board|ranks)"/));
  assert.deepEqual((await request(0,completed.deadline+1,null,1)).table.previousHand,end.previousHand);
  assert.equal((await request(1,completed.deadline+1,null,1)).table.previousHand,null);
  assert.equal(await db.prepare('SELECT COUNT(*) AS count FROM poker_achievement_days').first('count'),0);
  await db.batch(await pokerRemovalStatements(db,'p0','removed:0',completed.deadline+2));
  assert(!JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state')).practiceRecap);
});

test('account erasure is atomic across concurrent seats, removes private practice and safely retires committed live stacks',async t=>{
  const {request,send,db}=await game(t);
  const neutral='removed:0',now=night+20;
  const stale=await pokerRemovalStatements(db,'p0',neutral,now);
  await send(0,night,{command:'join'});
  await assert.rejects(db.batch(stale),/poker_table_version/);
  const first=(await send(1,night,{command:'join'})).table;
  await send(0,night+1,{command:'act',handId:first.handId,revision:first.revision,action:'allin'});
  await send(0,night+2,{command:'practice',table:2});
  const original=(await request(1,night+3,null,1)).table;
  await db.batch([...(await pokerRemovalStatements(db,'p0',neutral,now)),db.prepare('DELETE FROM members WHERE id=?').bind('p0')]);
  assert.equal((await request(2,now,null,2)).table.practiceAvailable,true);
  const waiting=(await request(1,now,null,1)).table;
  assert.equal(waiting.pot,original.pot);
  assert.deepEqual(waiting.players.find(p=>p.id==='p1').hole,original.players.find(p=>p.id==='p1').hole);
  assert(waiting.players.find(p=>p.id===neutral).leaving);
  assert.equal(waiting.actions.find(e=>e.action==='allin').name,'Удалённый сотрудник');
  const done=(await send(1,now+1,{command:'act',action:'call',handId:waiting.handId,revision:waiting.revision})).table;
  assert.equal(done.phase,'complete');assert.equal(done.pot,3000);
  const after=(await request(2,done.deadline,null,1)).table;
  assert.equal(after.previousHand.handId,first.handId);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM poker_wallets WHERE member_id IN (?,?)').bind('p0',neutral).first('n'),0);
  const all=(await db.prepare('SELECT state FROM poker_tables').all()).results.map(r=>r.state).join('');
  assert(!all.includes('"p0"'));assert(!all.includes('Игрок 1'));
  // Removing the other former participant later also scrubs the prior result.
  await db.batch(await pokerRemovalStatements(db,'p1','removed:1',done.deadline+1));
  const archived=(await request(2,done.deadline+1,null,1)).table.previousHand;
  assert(archived.actions.every(e=>e.name==='Удалённый сотрудник'));assert(archived.payouts.every(e=>e.name==='Удалённый сотрудник'));
});

test('live net wins settle once alongside the pot, excluding uncalled bets, wallet grants and rebuys',async t=>{
  const {request,send,db}=await game(t);
  const rows=()=>db.prepare('SELECT member_id,day,wins,net_chips FROM poker_achievement_days ORDER BY member_id').all().then(r=>r.results.map(row=>({...row})));
  await send(0,night,{command:'join'});
  const first=(await send(1,night+1,{command:'join'})).table;
  const raised=(await send(0,night+2,{command:'act',action:'allin',handId:first.handId,revision:first.revision})).table;
  const fold={requestId:crypto.randomUUID(),table:1,command:'act',action:'fold',handId:raised.handId,revision:raised.revision};
  await db.prepare("CREATE TRIGGER fail_merits BEFORE INSERT ON poker_achievement_days BEGIN SELECT RAISE(ABORT,'test interruption'); END").run();
  await assert.rejects(request(1,night+3,fold),/test interruption/);
  assert.equal((await request(1,night+4,null,1)).table.revision,raised.revision);
  assert.deepEqual(await rows(),[]);
  await db.prepare('DROP TRIGGER fail_merits').run();
  const attempts=await Promise.all([request(1,night+5,fold),request(1,night+5,fold)]);
  assert.ok(attempts.every(a=>a.status===200&&a.table.phase==='complete'));
  assert.equal(attempts[0].table.payouts[0].amount,160);
  const result=[
    {member_id:'p0',day:'2026-11-20',wins:1,net_chips:80},
    {member_id:'p1',day:'2026-11-20',wins:0,net_chips:-80}
  ];
  assert.deepEqual(await rows(),result);
  await send(0,night+6,{command:'leave'});await send(1,night+7,{command:'leave'});
  await request(0,night+4*86400000);await send(0,night+4*86400000,{command:'join',table:3});
  assert.deepEqual(await rows(),result);
  await db.prepare("DELETE FROM members WHERE id='p1'").run();
  assert.deepEqual(await rows(),result.slice(0,1));
});

test('an expired hand uses the actual turn deadline when collected after Moscow midnight',async t=>{
  const {request,send,db}=await game(t);
  const firstStamp=night-2000;
  await send(0,firstStamp,{command:'join'});
  const tab=(await send(1,firstStamp,{command:'join'})).table;
  assert.equal(new Date(tab.deadline).toISOString(),'2026-11-20T20:59:55.000Z');
  const reads=await Promise.all([request(1,night+30000,null,1),request(2,night+30000,null,1)]);
  assert.ok(reads.every(r=>r.table.phase==='complete'));
  const {results}=await db.prepare('SELECT day,wins,net_chips FROM poker_achievement_days ORDER BY net_chips').all();
  assert.deepEqual(results.map(row=>({...row})),[
    {day:'2026-11-20',wins:0,net_chips:-40},{day:'2026-11-20',wins:1,net_chips:40}
  ]);
});

test('live splits only earn wins on net profit and a side-pot payout can still be a net loss',async t=>{
  const {send,db}=await game(t);
  await send(0,night,{command:'join'});await send(1,night,{command:'join'});
  const read=()=>db.prepare('SELECT member_id,wins,net_chips FROM poker_achievement_days ORDER BY member_id').all().then(r=>r.results.map(row=>({...row})));
  async function settle(names,bets,folded,board,holes){
    const state=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
    const h=state.hand;
    h.players=names.map((id,seat)=>({id,name:id,seat,folded:folded.includes(seat),hole:holes[seat],
      stack:1500-bets[seat],contribution:bets[seat],actedAt:seat===0?null:0,streetBet:0}));
    h.board=board;h.bet=0;h.actorSeat=0;h.street='river';h.pot=bets.reduce((a,b)=>a+b,0);h.deadline=night+15000;
    state.nextAt=null;state.handId=crypto.randomUUID();
    await db.prepare("UPDATE poker_tables SET state=?,phase='river',due_at=? WHERE id=1").bind(JSON.stringify(state),h.deadline).run();
    const result=await send(0,night+1,{command:'act',action:'check',handId:state.handId,revision:state.revision});
    assert.equal(result.status,200);assert.equal(result.table.phase,'complete');
    return result.table;
  }
  const royal=['Ac','Kc','Qc','Jc','Tc'],hands=[['2h','3h'],['4h','5h'],['6h','7h']];
  await settle(['p0','p1'],[20,20],[],royal,hands);
  assert.deepEqual(await read(),[]);
  // The third participant leaves dead chips in the main pot.
  await send(2,night+1,{command:'join'});
  await settle(['p0','p1','p2'],[20,20,20],[2],royal,hands);
  assert.deepEqual(await read(),[{member_id:'p0',wins:1,net_chips:10},{member_id:'p1',wins:1,net_chips:10},{member_id:'p2',wins:0,net_chips:-20}]);
  // Player one wins the main pot. Player two gets a smaller side pot back, losing chips overall.
  await settle(['p0','p1','p2'],[80,100,100],[],['Ac','Kc','Qc','Jc','2d'],[['Tc','3h'],['Ah','3s'],['4d','5h']]);
  assert.deepEqual(await read(),[{member_id:'p0',wins:2,net_chips:170},{member_id:'p1',wins:1,net_chips:-50},{member_id:'p2',wins:0,net_chips:-120}]);
});

test('a profitable training hand and a completed legacy table leave live achievement totals unchanged',async t=>{
  const {request,send,db}=await game(t);
  const count=()=>db.prepare('SELECT COUNT(*) AS n FROM poker_achievement_days').first('n');
  const practice=(await send(0,night,{command:'practice'})).table;
  const state=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  const hand=state.practice.hand;
  hand.street='river';hand.board=['Ac','Kc','Qc','Jc','2d'];hand.bet=0;hand.pot=40;hand.actorSeat=0;
  hand.players.forEach((p,i)=>{
    p.hole=i?['4h','5h']:['Tc','3h'];p.stack=1480;p.streetBet=0;p.contribution=20;p.actedAt=i?0:null;
  });
  await db.prepare('UPDATE poker_tables SET state=? WHERE id=1').bind(JSON.stringify(state)).run();
  const finish=(await send(0,night+1,{command:'act',action:'check',handId:practice.handId,revision:practice.revision})).table;
  assert.equal(finish.phase,'complete');assert.deepEqual(finish.payouts.map(p=>[p.id,p.amount]),[['p0',40]]);
  assert.equal(await count(),0);

  await send(0,night+2,{command:'join'});const live=(await send(1,night+3,{command:'join'})).table;
  const done=(await send(0,night+4,{command:'act',action:'fold',handId:live.handId,revision:live.revision})).table;
  assert.equal(done.phase,'complete');assert.equal(await count(),2);
  // A database upgraded from the preceding release has the finished table, but no results ledger.
  await db.prepare('DELETE FROM poker_achievement_days').run();
  const before=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  delete before.hand.finishedAt;
  await db.prepare('UPDATE poker_tables SET state=? WHERE id=1').bind(JSON.stringify(before)).run();
  await request(1,done.deadline+1,null,1);
  assert.equal(await count(),0);
});


test('a spectator sees the board-playing split and never the folded hand, live or after reconnect',async t=>{
  const {send,request,db}=await game(t,4);
  await send(0,night,{command:'join'});await send(1,night,{command:'join'});
  await send(2,night,{command:'join'});
  const state=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  const h=state.hand,board=['Ac','Kc','Qc','Jc','Tc'];
  h.players=state.seats.map((p,seat)=>({...p,folded:seat===2,hole:[['2c','3d'],['4c','5d'],['6h','7s']][seat],
    stack:1480,contribution:20,streetBet:0,actedAt:seat===0?null:0}));
  h.board=board;h.street='river';h.bet=0;h.pot=60;h.actorSeat=0;h.deadline=night+17000;
  await db.prepare("UPDATE poker_tables SET state=?,phase='river',due_at=? WHERE id=1").bind(JSON.stringify(state),h.deadline).run();
  const before=(await request(3,night,null,1)).table;
  assert.deepEqual(before.winningHands,[]);
  assert.ok(before.players.every(p=>!p.hole));
  await send(0,night+1,{command:'act',action:'check',handId:state.handId,revision:state.revision});
  const done=(await request(3,night+2,null,1)).table;
  assert.deepEqual(done.winningHands,[1,0].map(seat=>({seat,rank:'Роял-флеш',cards:board,pots:[{index:0,amount:30}]})));
  assert(!JSON.stringify(done).match(/"(6h|7s)"/));
  assert.deepEqual((await request(0,night+2,null,1)).table.winningHands,done.winningHands);
  const legacy=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  delete legacy.hand.winningHands;
  await db.prepare('UPDATE poker_tables SET state=? WHERE id=1').bind(JSON.stringify(legacy)).run();
  assert.deepEqual((await request(3,night+3,null,1)).table.winningHands,done.winningHands);
  const archived=(await request(3,done.deadline+1,null,1)).table.previousHand;
  assert.deepEqual(archived.winningHands,done.winningHands);
  assert(!JSON.stringify(archived).match(/"(deck|hole|6h|7s|2c|3d|4c|5d)"/));
  assert.deepEqual((await request(3,done.deadline+2,null,1)).table.winningHands,[]);
  const compact=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  delete compact.previousHand.winningHands;
  await db.prepare('UPDATE poker_tables SET state=? WHERE id=1').bind(JSON.stringify(compact)).run();
  const old=(await request(3,done.deadline+3,null,1)).table.previousHand;
  assert.deepEqual(old.winningHands,[]);assert.equal(old.payouts.length,2);
});


function invitePushKeys(){
  const curve=createECDH('prime256v1');curve.generateKeys();
  const scalar=Buffer.from(curve.getPrivateKey().toString('hex').padStart(64,'0'),'hex');
  return {OKTA_PUSH_PUBLIC_KEY:curve.getPublicKey().toString('base64url'),OKTA_PUSH_PRIVATE_KEY:scalar.toString('base64url')};
}
async function inviteDevice(db,id){
  await approveFixture(db,id);
  const client=createECDH('prime256v1');client.generateKeys();
  const endpoint='https://fcm.googleapis.com/fcm/send/'+id;
  await db.prepare('INSERT INTO mention_push_devices(endpoint,p256dh,auth,member_id,all_messages) VALUES(?,?,?,?,0)')
    .bind(endpoint,client.getPublicKey().toString('base64url'),Buffer.alloc(16,7).toString('base64url'),id).run();
  return endpoint;
}
const inviteCommand=(requestId,table=1)=>({command:'invite',table,requestId});

test('live blinds rise every five minutes only between hands while training stays at 10/20',async t=>{
  const epoch=Date.parse('2026-11-20T12:00:00Z');
  assert.deepEqual([0,1,2,3,4,5,20].map(step=>pokerBlinds({blindEpoch:epoch},epoch+step*300000)),[
    [40,80],[80,160],[160,320],[320,640],[500,1000],[500,1000],[500,1000]
  ]);
  assert.deepEqual(pokerBlinds({},epoch),[40,80]);
  const {db,request,send}=await game(t);
  await send(0,night,{command:'join'});const first=(await send(1,night,{command:'join'})).table;
  assert.deepEqual(first.blinds,[40,80]);assert.equal(first.pot,120);
  const stored=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  assert.equal(stored.blindEpoch,night);
  const boundary=night+300000;
  stored.hand.deadline=boundary+17000;
  await db.prepare("UPDATE poker_tables SET state=?,due_at=? WHERE id=1").bind(JSON.stringify(stored),stored.hand.deadline).run();
  const unchanged=(await request(0,boundary,null,1)).table;
  assert.equal(unchanged.handId,first.handId);assert.deepEqual(unchanged.blinds,[40,80]);
  const completed=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  completed.hand.street='complete';completed.hand.finishedAt=boundary;completed.nextAt=boundary+1;
  await db.prepare('UPDATE poker_tables SET state=?,due_at=? WHERE id=1').bind(JSON.stringify(completed),completed.nextAt).run();
  const next=(await request(0,boundary+1,null,1)).table;
  assert.notEqual(next.handId,first.handId);assert.deepEqual(next.blinds,[80,160]);
  const still=JSON.parse(await db.prepare('SELECT state FROM poker_tables WHERE id=1').first('state'));
  assert.equal(still.blindEpoch,night);
  const practice=(await send(2,boundary+2,{command:'practice',table:2})).table;
  assert(practice.practice);assert.deepEqual(practice.blinds,[10,20]);
});

test('lobby rating covers only the current period, orders deterministically and marks the viewer',async t=>{
  const {db,request}=await game(t,5);
  for(let i=0;i<5;i++)await request(i,night);
  await db.prepare("UPDATE members SET role='assistant' WHERE id='p3'").run();
  await db.prepare("UPDATE members SET role='removed' WHERE id='p4'").run();
  const period=lastPokerReset(cafeDay(night));
  const previous=db.prepare('INSERT INTO poker_achievement_days(member_id,day,wins,net_chips) VALUES(?,?,?,?)');
  await db.batch([
    previous.bind('p0',period,2,100),previous.bind('p1',period,2,200),previous.bind('p2',period,3,-50),
    previous.bind('p0','2026-11-01',99,9999),previous.bind('p3',period,99,9999),previous.bind('p4',period,99,9999)
  ]);
  await db.batch(['q0','q1'].flatMap(id=>[
    db.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format) VALUES(?,'Игрок 2','barista',?,'brew','brew')").bind(id,night),
    db.prepare("INSERT INTO poker_wallets(member_id,balance,daily_day) VALUES(?,1500,'2026-11-20')").bind(id),
    previous.bind(id,period,2,200)
  ]));
  const lobby=await request(0,night);
  assert.equal(lobby.ratingPeriod,period);
  assert.deepEqual(lobby.rating.map(({id,wins,netChips,own,rank})=>({id,wins,netChips,own,rank})),[
    {id:'p2',wins:3,netChips:-50,own:false,rank:1},
    {id:'p1',wins:2,netChips:200,own:false,rank:2},
    {id:'q0',wins:2,netChips:200,own:false,rank:3},
    {id:'q1',wins:2,netChips:200,own:false,rank:4},
    {id:'p0',wins:2,netChips:100,own:true,rank:5}
  ]);
});

test('lobby rating is capped at twenty ranked rows',async t=>{
  const {db,request}=await game(t,1);
  const period=lastPokerReset(cafeDay(night));
  const rows=[];
  for(let i=0;i<25;i++){
    const id='q'+String(i).padStart(2,'0');
    rows.push(db.prepare("INSERT INTO members(id,name,role,joined_at,home_format,active_format) VALUES(?,?,'barista',?,'brew','brew')").bind(id,'Участник '+id,night));
    rows.push(db.prepare("INSERT INTO poker_wallets(member_id,balance,daily_day) VALUES(?,1500,'2026-11-20')").bind(id));
    rows.push(db.prepare('INSERT INTO poker_achievement_days(member_id,day,wins,net_chips) VALUES(?,?,?,?)').bind(id,period,1,25-i));
  }
  await db.batch(rows);
  const lobby=await request(0,night);
  assert.equal(lobby.rating.length,20);assert.deepEqual(lobby.rating.map(p=>p.rank),Array.from({length:20},(_,i)=>i+1));
  assert.equal(lobby.rating[0].id,'q00');assert.equal(lobby.rating.at(-1).id,'q19');
});

test('poker invites are seated-only, idempotent, rate limited and do not move chips or game state',async t=>{
  const {db,request,send,total}=await game(t,2,invitePushKeys());
  await send(0,night,{command:'join'});
  const endpoint=await inviteDevice(db,'p1');
  let calls=0;
  const transport=async url=>{calls++;assert.equal(url,endpoint);return new Response(null,{status:201});};
  const requestId=crypto.randomUUID();
  const outsider=await request(1,night,inviteCommand(crypto.randomUUID()),1,transport);
  assert.equal(outsider.status,403);assert.equal(calls,0);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM poker_commands').first('n'),1); // the join receipt

  const before=await db.prepare('SELECT state,version FROM poker_tables WHERE id=1').first();
  const first=await request(0,night,inviteCommand(requestId),1,transport);
  assert.equal(first.status,200);assert.equal(first.invited,true);assert.equal(calls,1);
  assert.deepEqual(await db.prepare('SELECT state,version FROM poker_tables WHERE id=1').first(),before);
  assert.equal(await total(),3000);

  const retry=await request(0,night,inviteCommand(requestId),1,transport);
  assert.equal(retry.status,200);assert.equal(retry.invited,true);assert.equal(calls,1);
  const conflict=await request(0,night,inviteCommand(requestId,2),1,transport);
  assert.equal(conflict.status,409);assert.equal(calls,1);

  const limitedId=crypto.randomUUID();
  const limited=await request(0,night,inviteCommand(limitedId),1,transport);
  assert.equal(limited.status,429);assert.equal(calls,1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM poker_commands WHERE request_id=?').bind(limitedId).first('n'),0);
  const nextMinute=await request(0,night+60000,inviteCommand(limitedId),1,transport);
  assert.equal(nextMinute.status,200);assert.equal(calls,2);
  assert.equal((await request(0,night+60000,inviteCommand(requestId),1,transport)).status,200);
  assert.equal(calls,2);
});

test('a failed poker push releases its receipt and minute marker so the same request can be retried',async t=>{
  const {db,request,send,total}=await game(t,2,invitePushKeys());
  await send(0,night,{command:'join'});await inviteDevice(db,'p1');
  let status=503,calls=0;
  const transport=async()=>{calls++;return new Response(null,{status});};
  const requestId=crypto.randomUUID(),before=await db.prepare('SELECT state,version FROM poker_tables WHERE id=1').first();
  const failed=await request(0,night,inviteCommand(requestId),1,transport);
  assert.equal(failed.status,503);assert.equal(calls,2);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM poker_commands WHERE request_id=?').bind(requestId).first('n'),0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM settings WHERE id LIKE 'poker-invite/%'").first('n'),0);
  assert.deepEqual(await db.prepare('SELECT state,version FROM poker_tables WHERE id=1').first(),before);
  assert.equal(await total(),1500);

  status=201;
  const recovered=await request(0,night,inviteCommand(requestId),1,transport);
  assert.equal(recovered.status,200);assert.equal(calls,3);
  assert.equal((await request(0,night,inviteCommand(requestId),1,transport)).status,200);
  assert.equal(calls,3);
});

test('poker invite reports disabled push configuration without retaining a successful receipt',async t=>{
  const {db,request,send}=await game(t,2);
  await send(0,night,{command:'join'});
  const requestId=crypto.randomUUID();
  const result=await request(0,night,inviteCommand(requestId),1);
  assert.equal(result.status,503);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM poker_commands WHERE request_id=?').bind(requestId).first('n'),0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM settings WHERE id LIKE 'poker-invite/%'").first('n'),0);
});

test('table chat is private to seated players, bounded, retry safe and independent of turns',async t=>{
  const {request,send,total}=await game(t);
  await send(0,night,{command:'join'});
  const joined=await send(1,night,{command:'join'}),delivered=await total();
  const cmd={command:'chat',text:' За столом ',requestId:crypto.randomUUID()};
  const sent=await send(0,night+1,cmd);
  assert.equal(sent.status,200);assert.equal(sent.table.revision,joined.table.revision);
  assert.equal((await send(0,night+2,cmd)).table.chat.length,1);
  assert.equal((await request(1,night+2,null,1)).table.chat[0].text,'За столом');
  assert.equal((await request(2,night+2,null,1)).table.chat,undefined);
  assert.equal((await send(2,night+2,{command:'chat',text:'Вход'})).status,403);
  assert.equal((await send(0,night+2,{command:'chat',table:2,text:'Другой стол'})).status,403);
  assert.equal((await send(0,night+2,{command:'chat',text:' '})).status,400);
  for(let i=0;i<41;i++)await send(1,night+3+i,{command:'chat',text:String(i)});
  const recent=(await request(0,night+46,null,1)).table.chat;
  assert.equal(recent.length,40);assert.equal(recent[0].text,'1');
  assert.equal(await total(),delivered+1500); // viewing the table credited the third test wallet
  await send(0,night+47,{command:'leave'});await send(1,night+48,{command:'leave'});
  const again=await send(2,night+49,{command:'join'});assert.deepEqual(again.table.chat,[]);
});

for(const status of [429,503])test('poker explicit Web '+status+' respects Retry-After and leaves no competing retry',async t=>{
  const {db,request,send}=await game(t,2,invitePushKeys());await send(0,night,{command:'join'});await inviteDevice(db,'p1');
  let calls=0;const transport=async()=>{calls++;return new Response(null,{status,headers:{'Retry-After':'120'}});};
  const id=crypto.randomUUID();assert.equal((await request(0,night,inviteCommand(id),1,transport)).status,503);assert.equal(calls,1);
  assert.equal(await db.prepare("SELECT COUNT(*) FROM settings WHERE id LIKE 'web-push-retry/%' OR id LIKE 'poker-invite/%'").first('COUNT(*)'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) FROM poker_commands WHERE request_id=?').bind(id).first('COUNT(*)'),0);
});
test('partial poker acceptance commits the command and ambiguous Web outcome has no competing automatic retry',async t=>{
  const {db,request,send}=await game(t,3,invitePushKeys());await send(0,night,{command:'join'});await inviteDevice(db,'p1');await inviteDevice(db,'p2');
  let calls=0;const transport=async()=>{calls++;return new Response(null,{status:calls===1?201:503,headers:{'Retry-After':'120'}});};
  const id=crypto.randomUUID();assert.equal((await request(0,night,inviteCommand(id),1,transport)).status,200);assert.equal(calls,2);
  assert.equal((await request(0,night,inviteCommand(id),1,transport)).status,200);assert.equal(calls,2);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'web-push-retry/%'").first('n'),0);
  const later=crypto.randomUUID();const ambiguous=async()=>{calls++;throw Error('Synthetic lost response');};
  assert.equal((await request(0,night+60000,inviteCommand(later),1,ambiguous)).status,200);assert.equal(calls,4);
  assert.equal((await request(0,night+60000,inviteCommand(later),1,ambiguous)).status,200);assert.equal(calls,4);
});
test('expired device does not turn an explicit poker rejection into acceptance',async t=>{
  const {db,request,send}=await game(t,3,invitePushKeys());await send(0,night,{command:'join'});await inviteDevice(db,'p1');await inviteDevice(db,'p2');
  let calls=0;const transport=async(_url,options)=>{assert.equal(new Headers(options.headers).get('ttl'),'60');calls++;return new Response(null,{status:calls===1?410:503,headers:{'Retry-After':'120'}});};
  const id=crypto.randomUUID();assert.equal((await request(0,night,inviteCommand(id),1,transport)).status,503);assert.equal(calls,2);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM poker_commands WHERE request_id=?').bind(id).first('n'),0);
});
