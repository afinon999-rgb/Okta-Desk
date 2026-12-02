import {act,archiveHand,createHand,evaluateSeven,legalActions,timeout} from './poker-engine.js';

const initialStack=1500, intermission=4500, thinkMs=1300;
const allCards=[...'cdhs'].flatMap(suit=>[...'23456789TJQKA'].map(rank=>rank+suit));

// Simulate a few possible runouts using only information the seated dealer can see.
export function octopusMove(hole,board,legal,pot,currentBet,random=Math.random){
  const known=new Set([...hole,...board]),unknown=allCards.filter(card=>!known.has(card));
  let wins=0;
  for(let sample=0;sample<16;sample++){
    const pool=unknown.slice();
    const draw=()=>{
      const index=Math.floor(random()*pool.length),card=pool[index];
      pool[index]=pool.at(-1);pool.pop();return card;
    };
    const opponent=[draw(),draw()],runout=[...board];
    while(runout.length<5)runout.push(draw());
    const mine=evaluateSeven([...hole,...runout]).value,theirs=evaluateSeven([...opponent,...runout]).value;
    wins+=mine===theirs ? 0.5 : Number(mine>theirs);
  }
  const equity=wins/16,price=legal.callAmount/Math.max(1,pot+legal.callAmount);
  if(legal.canRaise&&((equity>.68&&random()<.60)||random()<.035)){
    const to=Math.max(legal.minRaiseTo,currentBet+10*Math.round(pot/20));
    return {action:'raise',amount:Math.min(legal.maxRaiseTo,to)};
  }
  if(legal.canCheck)return {action:'check'};
  return {action:equity+.07<price?'fold':'call'};
}
function setClock(game,at){
  if(game.hand.street==='complete'){
    game.nextAt=at+intermission;game.botAt=null;
  }else{
    game.nextAt=null;
    game.botAt=game.hand.actorSeat===1?at+thinkMs:null;
  }
}
function deal(game,seats,button,now){
  if(game.hand)game.previousHand=archiveHand(game.hand,game.handId);
  game.hand=createHand(seats,button,now);
  game.hand.players[0].name=game.name;
  game.hand.players[1].name='Осьминог';
  game.handId=crypto.randomUUID();
  setClock(game,now);
}
export function startPractice(owner,now){
  const botId=owner.id==='poker-octopus'?'poker-octopus-2':'poker-octopus';
  const game={ownerId:owner.id,name:owner.name,botId,seen:now};
  deal(game,[{id:owner.id,seat:0,stack:initialStack},{id:botId,seat:1,stack:initialStack}],0,now);
  return game;
}
export function practiceDue(game){return game.nextAt??game.botAt??game.hand.deadline;}
export function playPractice(game,cmd,now){
  act(game.hand,game.ownerId,cmd.action,cmd.amount,now);
  game.seen=now;setClock(game,now);
}
export function advancePractice(game,now){
  if(game.hand.street==='complete'){
    if(now<game.nextAt)return game;
    if(game.hand.players.some(p=>p.stack===0))return null;
    deal(game,game.hand.players,1-game.hand.dealerSeat,now);
    return game;
  }
  while(game.hand.street!=='complete'&&practiceDue(game)<=now){
    const hand=game.hand,at=practiceDue(game);
    if(hand.actorSeat===1){
      const bot=hand.players[1],choice=octopusMove(bot.hole,hand.board,legalActions(hand,game.botId),hand.pot,hand.bet);
      act(hand,game.botId,choice.action,choice.amount,at);
    }else timeout(hand,at);
    setClock(game,hand.street==='complete'?now:at);
  }
  return game;
}
