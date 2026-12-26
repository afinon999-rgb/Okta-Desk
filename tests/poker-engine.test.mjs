import test from 'node:test';
import assert from 'node:assert/strict';
import {act, createHand, archiveHand, winningHands, evaluateSeven, leaveHand, legalActions, timeout, TURN_MS} from '../src/poker-engine.js';

const players = (...stacks) => stacks.map((stack,seat) => ({id:'p'+seat,seat,stack}));
const hand = (...stacks) => createHand(players(...stacks),0,0);
const actor = h => h.players.find(p=>p.seat===h.actorSeat);
const move = (h,action,amount) => act(h,actor(h).id,action,amount,h.deadline-1);
const options = h => legalActions(h,actor(h).id);
function checkToShowdown(h) {
  for(let i=0;h.street!=='complete';i++){
    assert(i<45,'hand terminates');
    move(h,options(h).canCheck?'check':'call');
  }
}
function rigDeal(h,holes,board) {
  const used=new Set([...board,...holes.flat()]);
  assert.equal(used.size,board.length+holes.flat().length);
  h.players.forEach((p,i)=>{p.hole=holes[i];});
  const burns=['2c','3c','4c','5c','6c','7c','8c','9c'].filter(c=>!used.has(c));
  h.deck=[burns[0],...board.slice(0,3),burns[1],board[3],burns[2],board[4]].reverse();
}
const chips = h => h.players.reduce((n,p)=>n+p.stack,0)+(h.street==='complete'?0:h.pot);

test('deals without replacement to ten; uses seat order and heads-up blind/first action rules',()=>{
  const h=hand(...Array(10).fill(1500));
  assert.equal(h.deck.length,32);assert.equal(new Set([...h.deck,...h.players.flatMap(p=>p.hole)]).size,52);
  assert.equal(h.actorSeat,3);assert.deepEqual(h.blinds,{small:10,big:20,smallSeat:1,bigSeat:2});
  assert.equal(chips(h),15000);assert.equal(h.deadline,17000);
  const two=createHand([{seat:9,id:'x',stack:100},{seat:2,id:'y',stack:100}],9,0);
  assert.equal(two.actorSeat,9);assert.equal(two.blinds.smallSeat,9);assert.equal(two.blinds.bigSeat,2);
  move(two,'call');assert.equal(two.actorSeat,2);assert(options(two).canCheck);
  move(two,'check');assert.equal(two.street,'flop');assert.equal(two.board.length,3);
  assert.equal(two.actorSeat,2);assert.equal(two.deck.length,44);
  checkToShowdown(two);assert.equal(two.board.length,5);assert.equal(two.deck.length,40);assert.equal(chips(two),200);
  assert.throws(()=>createHand(players(...Array(11).fill(10)),0));assert.throws(()=>createHand(players(12,13),8));
});

test('custom blind levels set the initial pot and the minimum wager on every later street',()=>{
  const h=createHand(players(1000,1000),0,0,80);
  assert.deepEqual(h.blinds,{small:40,big:80,smallSeat:0,bigSeat:1});assert.equal(h.pot,120);assert.equal(h.minRaise,80);
  move(h,'call');move(h,'check');assert.equal(h.street,'flop');assert.equal(h.minRaise,80);assert.equal(options(h).minRaiseTo,80);
  move(h,'raise',80);move(h,'call');assert.equal(h.street,'turn');assert.equal(h.minRaise,80);assert.equal(options(h).minRaiseTo,80);
  for(const invalid of [0,1,3,20.5,NaN,Infinity])assert.throws(()=>createHand(players(100,100),0,0,invalid));
});

test('evaluates best five, all categories, ace-low straights, hidden full houses and flush kickers',()=>{
  const score=s=>evaluateSeven(s.split(' ')).value;
  const ordered=['Ac Ks 9c 7h 5d 4s 2d','Ac As Jh 9d 7c 4s 2h','Ac As Jh Jd 7c 4s 2h',
    'Ac As Ah Jd 7c 4s 2h','Ac 2d 3s 4c 5h Js Td','Ac Jc 9c 8c 5c 4d 3h',
    'Ac As Ah Jc Jd Js 3h','Ac As Ah Ad Jd 9s 3h','Ac 2c 3c 4c 5c Js Qd'];
  for(let i=1;i<ordered.length;i++)assert(score(ordered[i])>score(ordered[i-1]));
  assert(score('6d 5c 4h 3s 2d Kc Ad')>score('Ad 5c 4h 3s 2d Kc Jd'));
  assert(score('Ac Jc 9c 8c 6c 4c 3h')>score('Ac Jc 9c 8c 5c 4c 3h'));
  assert(score('Ac As Kh Kc Qh Qd Js')>score('Ac As Kh Kc Jh Jd 9s'));
  assert(score('Ac As Ah Jc Jd Js 3h')>score('Jc Jd Jh As Ad 4c 3h'));
  assert.throws(()=>score('As As Ad Ac 4c 3d 2s'));
});

test('illegal and expired actions leave the hand intact, timeout checks for free or folds to a bet',()=>{
  const h=hand(200,200,200);
  for(const [id,action,amount,now] of [['p1','call',null,1],['p0','check',null,1],['p0','raise',35,1],['p0','raise',55.5,1],['p0','raise',220,1],['p0','call',null,17000]]){
    const snapshot=JSON.stringify(h);assert.throws(()=>act(h,id,action,amount,now));assert.equal(JSON.stringify(h),snapshot);
  }
  assert.equal(timeout(h,16999),false);assert.equal(timeout(h,17000),true);assert.equal(h.players[0].folded,true);
  assert.equal(h.deadline,17000+TURN_MS);move(h,'call');assert.equal(h.actorSeat,2);
  timeout(h,h.deadline);assert.equal(h.street,'flop');assert.equal(h.players[2].folded,false);assert.equal(h.actorSeat,1);
  const snapshot=h.deadline;assert.equal(leaveHand(h,'p0',snapshot-100),false);assert.equal(h.deadline,snapshot);
  assert.equal(leaveHand(h,'p2',snapshot-100),true);assert.equal(h.street,'complete');assert.equal(h.showdown,false);
  assert.deepEqual(h.board,h.board.slice(0,3));assert.equal(chips(h),600);
});

test('short all-ins require a call and do not reopen raising until cumulative increases reach a full raise',()=>{
  const h=hand(130,150,500,500);
  assert.equal(h.actorSeat,3);move(h,'raise',100);assert.equal(h.minRaise,80);move(h,'allin');move(h,'allin');move(h,'call');
  assert.equal(h.actorSeat,3);assert.equal(options(h).callAmount,50);assert(!options(h).canRaise&&!options(h).canAllIn);
  assert.throws(()=>move(h,'raise',240));move(h,'call');assert.equal(h.street,'flop');
  const reopened=hand(140,180,500,500);move(reopened,'raise',100);move(reopened,'allin');move(reopened,'allin');move(reopened,'call');
  assert.equal(options(reopened).minRaiseTo,260);assert(options(reopened).canRaise);
  move(reopened,'raise',260);assert.equal(reopened.actorSeat,2);assert.equal(options(reopened).callAmount,80);
});

test('turn history keeps actual additions, street totals, automatic actions and bounded order',()=>{
  const h=hand(20000,20000);
  const summary=e=>[e.action,e.amount,e.total,e.street,e.reason];
  assert.deepEqual(h.actions.map(summary),[['smallBlind',10,10,'preflop','blind'],['bigBlind',20,20,'preflop','blind']]);
  act(h,'p0','call',null,17000-1);
  assert.deepEqual(summary(h.actions.at(-1)),['call',10,20,'preflop','turn']);
  const end=h.deadline;timeout(h,end);
  assert.deepEqual(summary(h.actions.at(-1)),['check',0,20,'preflop','timeout']);assert.equal(h.actions.at(-1).at,end);
  act(h,'p1','raise',20,end+1);
  assert.deepEqual(summary(h.actions.at(-1)),['bet',20,20,'flop','turn']);
  for(let i=0;i<70;i++)move(h,'raise',h.bet+20);
  assert.equal(h.actions.length,48);
  assert(h.actions.every((e,i)=>!i||e.seq===h.actions[i-1].seq+1));assert.equal(h.actions.at(-1).total,1420);
  const last=h.actions.at(-1);assert.equal(last.action,'raise');assert.equal(last.amount,40);
  timeout(h,h.deadline);assert.equal(h.actions.at(-1).reason,'timeout');assert.equal(h.actions.at(-1).action,'fold');
  const short=hand(100,35);act(short,'p0','allin',null,1);act(short,'p1','call',null,2);
  assert.deepEqual(short.actions.slice(-2).map(summary),[['allin',90,100,'preflop','turn'],['allin',15,35,'preflop','turn']]);
});

test('action labels use the wager and stack at the time of payment, including short raises, blinds and calls',()=>{
  const display=e=>[e.action,e.wager,e.allIn,e.amount,e.total];
  const first=hand(300,40);
  move(first,'call');assert.deepEqual(display(first.actions.at(-1)),['call','call',false,10,20]);
  move(first,'check');move(first,'raise',20);
  assert.deepEqual(display(first.actions.at(-1)),['allin','bet',true,20,20]);
  const short=hand(300,75);
  move(short,'raise',60);move(short,'allin');
  assert.deepEqual(display(short.actions.at(-1)),['allin','raise',true,55,75]);
  assert(!options(short).canRaise);move(short,'call');
  assert.deepEqual(display(short.actions.at(-1)),['call','call',false,15,75]);
  for(const verb of ['allin','call']){
    const partial=hand(400,60);move(partial,'raise',120);move(partial,verb);
    assert.deepEqual(display(partial.actions.at(-1)),['allin','call',true,40,60]);
    assert.equal(partial.pot,120);
  }
  assert.deepEqual(display(hand(10,200).actions[0]),['smallBlind',null,true,10,10]);
  assert.deepEqual(display(hand(300,7).actions[1]),['bigBlind',null,true,7,7]);
  assert.deepEqual(display(hand(300,300).actions[1]),['bigBlind',null,false,20,20]);
  const left=hand(400,400,400);
  leaveHand(left,'p1',1,'idle');assert.equal(left.actions.at(-1).reason,'idle');
  assert.deepEqual(display(left.actions.at(-1)),['fold',null,false,0,10]);
  timeout(left,left.deadline);assert.equal(left.actions.at(-1).reason,'timeout');
  assert.deepEqual(display(left.actions.at(-1)),['fold',null,false,0,0]);
});

test('main and side pots pay different hands, return unmatched chips and retain all-in players who leave',()=>{
  const h=hand(50,100,150);
  rigDeal(h,[['Ah','Ad'],['Kh','Kd'],['Qh','Qd']],['2s','3d','7s','8h','Tc']);
  move(h,'allin');assert.equal(leaveHand(h,'p0',2),false);move(h,'allin');
  assert.equal(options(h).canRaise,false);assert.equal(options(h).canAllIn,false);move(h,'call');
  assert.equal(h.street,'complete');assert.equal(h.showdown,true);assert.equal(h.pot,250);
  assert.equal(h.outcome,'sidePots');
  assert.deepEqual(h.players.map(p=>p.stack),[150,100,50]);assert.deepEqual(h.payouts,[{id:'p0',amount:150},{id:'p1',amount:100}]);
  assert.equal(h.ranks.p0,'Пара');
  const multiple=[
    {seat:0,pots:[{index:0,amount:150}],rank:'Пара',cards:['Ah','Ad','Tc','8h','7s']},
    {seat:1,pots:[{index:1,amount:100}],rank:'Пара',cards:['Kh','Kd','Tc','8h','7s']}
  ];
  assert.deepEqual(winningHands(h),multiple);
  assert.deepEqual(archiveHand(h,'round').winningHands,multiple);
  delete h.winningHands; // Prior release, before this settlement aged out of live state.
  assert.deepEqual(winningHands(h),multiple);
  const overbet=hand(1000,100);
  rigDeal(overbet,[['Ah','Ad'],['Kh','Kd']],['2s','3d','7s','8h','Tc']);
  move(overbet,'allin');move(overbet,'call');assert.equal(overbet.pot,200);
  assert.equal(overbet.players[0].contribution,100);assert.deepEqual(overbet.players.map(p=>p.stack),[1100,0]);
});

test('ties split each pot, with an odd chip awarded to the first winning seat left of the dealer',()=>{
  const h=hand(100,100,100);
  rigDeal(h,[['Ad','Jc'],['Kh','2c'],['As','Jh']],['Qh','Qd','3s','6c','8h']);
  move(h,'raise',21+20);move(h,'call');move(h,'call');
  move(h,'fold');checkToShowdown(h);assert.equal(h.pot,123);
  assert.equal(h.outcome,'split');
  assert.deepEqual(winningHands(h),[
    {seat:2,pots:[{index:0,amount:62}],rank:'Пара',cards:['Qh','Qd','As','Jh','8h']},
    {seat:0,pots:[{index:0,amount:61}],rank:'Пара',cards:['Qh','Qd','Ad','Jc','8h']}
  ]);
  assert.deepEqual(h.players.map(p=>p.stack),[120,59,121]);assert.equal(chips(h),300);
});

test('a short big blind creates no free dry side pot or extra blind payment heads-up',()=>{
  const h=hand(4,200);assert.equal(h.street,'complete');assert.equal(h.pot,8);assert.equal(chips(h),204);
  const partial=hand(200,14);assert.equal(partial.actorSeat,0);assert.equal(options(partial).callAmount,4);assert(!options(partial).canAllIn);
  move(partial,'call');assert.equal(partial.pot,28);
  const multi=hand(100,100,7);assert.equal(options(multi).callAmount,20);
  move(multi,'fold');assert.equal(multi.street,'complete');assert.equal(multi.pot,14);assert.equal(chips(multi),207);
});

test('out of turn departures retain the active timer, a fold ends the hand without revealing cards',()=>{
  const h=hand(300,300,300,300);
  assert.equal(h.actorSeat,3);const original=h.deadline;
  assert(leaveHand(h,'p1',2300));assert.equal(h.actorSeat,3);assert.equal(h.deadline,original);
  move(h,'raise',100);assert(leaveHand(h,'p0',12000));move(h,'fold');
  assert.equal(h.street,'complete');assert.equal(h.showdown,false);assert.equal(h.board.length,0);assert.equal(chips(h),1200);
  assert.equal(h.outcome,'uncontested');
  assert.equal(h.pot,50);assert.equal(h.payouts[0].id,'p3');
});

test('serialized random hands finish and conserve chips across all legal play and departures',()=>{
  let randomState=302782;
  const roll=max=>{randomState=(1664525*randomState+1013904223)>>>0;return randomState%max;};
  for(let n=0;n<350;n++){
    const entrants=players(...Array.from({length:2+roll(9)},()=>1+roll(1500)));
    let h=createHand(entrants,roll(entrants.length),0);
    const total=entrants.reduce((sum,p)=>sum+p.stack,0);
    for(let tick=0;h.street!=='complete';tick++){
      assert(tick<180);assert.equal(chips(h),total);
      h=JSON.parse(JSON.stringify(h));const o=options(h), choice=roll(8);
      if(choice===0)timeout(h,h.deadline);
      else if(choice===1)move(h,'fold');
      else if(choice===2)leaveHand(h,h.players[roll(h.players.length)].id,h.deadline-1);
      else if(choice===3&&o.canAllIn)move(h,'allin');
      else if(choice===4&&o.canRaise)move(h,'raise',o.minRaiseTo+roll(o.maxRaiseTo-o.minRaiseTo+1));
      else move(h,o.canCheck?'check':'call');
    }
    assert.equal(chips(h),total);assert.equal(h.payouts.reduce((sum,p)=>sum+p.amount,0),h.pot);
    assert(h.players.every(p=>Number.isSafeInteger(p.stack)&&p.stack>=0));
    assert.equal(h.actorSeat,null);assert.equal(h.deadline,null);
  }
});


test('the displayed five match the exact scoring ranks, suit and kickers in all hand classes',()=>{
  const examples=[
    ['Ah Ks Qh Jc 8h 7c 6h','Ah Ks Qh Jc 8h','Старшая карта'],
    ['5h As 5d Qc 7c 8h 3h','5h 5d As Qc 8h','Пара'],
    ['Kh Qs Jd Jc As Ks Qh','Kh Ks Qs Qh As','Две пары'],
    ['2h Ac 2d 2c Jh Tc 8s','2h 2d 2c Ac Jh','Тройка'],
    ['3h 4c 5s 6d 2h 2s Ad','6d 5s 4c 3h 2h','Стрит'],
    ['Ah 2c 3s 4s 5h Jh 8s','5h 4s 3s 2c Ah','Стрит'],
    ['Ah 3h Th 9h 6h 4h 3s','Ah Th 9h 6h 4h','Флеш'],
    ['Ah Jd Js Ad 8c Jh Ac','Ah Ad Ac Jd Js','Фулл-хаус'],
    ['9h 9c 9d 9s Ac Jh Jd','9h 9c 9d 9s Ac','Каре'],
    ['Ac 3c 2c 4c 5c 5h Ah','5c 4c 3c 2c Ac','Стрит-флеш'],
    ['Th Td Jd Qd Ad Kd 9d','Ad Kd Qd Jd Td','Роял-флеш']
  ];
  for(const [seven,five,label] of examples){
    const cards=seven.split(' '), score=evaluateSeven(cards,true);
    assert.equal(score.value,evaluateSeven(cards).value);
    assert.equal(score.label,label);
    assert.deepEqual(score.cards,five.split(' '));
  }
});

test('raises below and above 500 conserve both practice stacks and explain the sole legal 500',()=>{
 for(const amount of [40,499,500,501,1500]){
  const h=hand(1500,1500),player=actor(h);
  assert.equal(options(h).minRaiseTo,40);assert.equal(options(h).maxRaiseTo,1500);
  move(h,'raise',amount);
  assert.equal(player.streetBet,amount);
  assert.equal(h.players.reduce((n,p)=>n+p.stack+p.contribution,0),3000);
 }
 const h=hand(1500,500);move(h,'raise',260);
 assert.equal(options(h).minRaiseTo,500);assert.equal(options(h).maxRaiseTo,500);
 assert(options(h).canRaise);
});
