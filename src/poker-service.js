import { cafeDay,pokerDealerAway } from './shared.js';
import { createHand, act, archiveHand, leaveHand, legalActions, timeout, TURN_MS, SMALL_BLIND, BIG_BLIND, upgradeHand, winningHands } from './poker-engine.js';

import {startPractice,advancePractice,practiceDue,playPractice} from './poker-practice.js';
import {lastPokerReset,pokerDealerWindow,resetPokerPeriod} from './poker-period.js';
import {deliverPokerInvite} from './server/push.js';

const dailyChips=1500, idleLimit=90000, heartbeat=35000, intermission=4500;
const blindInterval=5*60000, bigBlindLevels=[80,160,320,640,1000];
export function pokerBlinds(state,now){
  const elapsed=Number.isSafeInteger(state.blindEpoch)?Math.max(0,now-state.blindEpoch):0;
  const level=Math.min(bigBlindLevels.length-1,Math.floor(elapsed/blindInterval));
  const big=bigBlindLevels[level];return [big/2,big];
}
const sqlWallet='SELECT balance,daily_day,table_id FROM poker_wallets WHERE member_id=?';
const response=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
class GameError extends Error {
  constructor(message,status=400){super(message);this.status=status;}
}
const requireGame=(condition,message,status)=>{if(!condition)throw new GameError(message,status);};

async function ensureTables(db){
  const initial=JSON.stringify({seats:[],hand:null,handId:null,revision:0,button:-1,nextAt:null,blindEpoch:null});
  await db.prepare('INSERT OR IGNORE INTO poker_tables(id,state) VALUES(1,?),(2,?),(3,?)').bind(initial,initial,initial).run();
}
async function walletForDay(db,id,now,wallet){
  const day=cafeDay(now);
  if(!wallet||wallet.daily_day<day){
    const [, , result]=await db.batch([
      db.prepare(`INSERT INTO poker_wallets(member_id,balance,daily_day)
        SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM poker_calendar WHERE reset_on>?)
        ON CONFLICT(member_id) DO UPDATE SET
          balance=balance+excluded.balance*CAST(julianday(excluded.daily_day)-julianday(poker_wallets.daily_day) AS INTEGER),
          daily_day=excluded.daily_day
        WHERE daily_day<excluded.daily_day`).bind(id,lastPokerReset(day)===day?0:dailyChips,day,day),
      db.prepare('DELETE FROM poker_commands WHERE member_id=? AND created_at<?').bind(id,now-3*86400000),
      db.prepare(sqlWallet).bind(id)
    ]);
    wallet=result.results[0];
  }
  if(!wallet||wallet.daily_day>day){
    const reset=await db.prepare('SELECT reset_on FROM poker_calendar WHERE id=1').first('reset_on');
    requireGame(wallet&&day>=reset,'Игровой период изменился. Обновите стол.',409);
  }
  return wallet;
}
const baseView=(wallet,now)=>({wallet:wallet.balance,lastDailyDay:wallet.daily_day,myTable:wallet.table_id,serverNow:now,...pokerDealerWindow(now)});
async function pokerRating(db,viewer,now){
  const period=lastPokerReset(cafeDay(now));
  const {results}=await db.prepare(`SELECT m.id,m.name,SUM(a.wins) AS wins,SUM(a.net_chips) AS net_chips
    FROM poker_achievement_days a JOIN members m ON m.id=a.member_id
    WHERE a.day>=? AND m.role NOT IN ('assistant','removed')
    GROUP BY m.id,m.name ORDER BY wins DESC,net_chips DESC,m.name COLLATE NOCASE,m.id LIMIT 20`).bind(period).all();
  return {period,entries:results.map((row,index)=>({rank:index+1,id:row.id,name:row.name,wins:row.wins,netChips:row.net_chips,own:row.id===viewer.id}))};
}
function publicActions(hand){
  return (hand?.actions??[]).map(({seq,street,seat,action,amount,total,allIn,wager,reason,at})=>{
    // Old logs cannot reliably distinguish a full blind paid with the last
    // chips or the wager type behind an all-in. Never infer from today's pot.
    if(allIn===undefined){
      const blind={smallBlind:SMALL_BLIND,bigBlind:BIG_BLIND}[action];
      allIn=blind?(amount<blind?true:null):action==='allin';
    }
    if(wager===undefined)wager=['bet','raise','call'].includes(action)?action:null;
    return {seq,street,seat,action,amount,total,allIn,wager,reason,at,name:hand.players.find(p=>p.seat===seat)?.name??''};
  });
}
function archivedPayouts(hand,memberId){
  return hand.payouts.map(({seat,amount,rank})=>{
    const player=hand.players.find(p=>p.seat===seat);
    return {seat,amount,rank,name:player?.name??'',...(player?.id===memberId&&{own:true})};
  });
}
function view(id,state,memberId,practiceElsewhere,now){
  const training=state.practice?.ownerId===memberId?state.practice:null;
  const hand=training?.hand??state.hand,seats=training?hand.players:state.seats;
  const practiceAvailable=!practiceElsewhere&&!state.hand&&(!state.practice||!!training)&&
    (state.seats.length===0||state.seats.length===1&&state.seats[0].id===memberId);

  const players=seats.map(seat=>{
    const player=hand?.players.find(p=>p.id===seat.id);
    const show=player&&(player.id===memberId||hand.street==='complete'&&hand.showdown&&!player.folded);
    return {id:seat.id,name:seat.name,seat:seat.seat,stack:player?.stack??seat.stack,streetBet:player?.streetBet??0,
      folded:!!player?.folded,allIn:!!player&&!player.folded&&player.stack===0&&hand.street!=='complete',
      waiting:!!hand&&!player,leaving:!!seat.leaving,...(training&&seat.id===training.botId)&&{bot:true},...show&&{hole:player.hole}};
  });
  const mine=seats.find(p=>p.id===memberId);
  const complete=hand?.street==='complete';
  const finishedPractice=!training&&!hand&&state.practiceRecap?.ownerId===memberId?state.practiceRecap.hand:null;
  const previous=training?training.previousHand:finishedPractice??state.previousHand;
  const mayChat=!training&&mine&&!mine.leaving;
  return {id,...(mayChat&&{chat:state.chat||[],chatVersion:state.chatVersion||0}),practice:!!training,practiceAvailable,revision:state.revision,phase:hand?.street??'waiting',handId:training?.handId??state.handId,board:hand?.board??[],pot:hand?.pot??0,
    dealerSeat:hand?.dealerSeat??null,smallSeat:hand?.blinds?.smallSeat??null,bigSeat:hand?.blinds?.bigSeat??null,
    actorSeat:hand?.actorSeat??null,bet:hand?.bet??0,turnMs:TURN_MS,deadline:complete?(training?.nextAt??state.nextAt):(hand?.deadline??null),
    blinds:training?[SMALL_BLIND,BIG_BLIND]:hand?[hand.blinds.small,hand.blinds.big]:pokerBlinds(state,now),
    actions:publicActions(hand),
    previousHand:previous?{handId:previous.handId,outcome:previous.outcome,winningHands:previous.outcome==='uncontested'?[]:previous.winningHands??[],actions:publicActions(previous),payouts:archivedPayouts(previous,memberId)}:null,
    ...(finishedPractice&&{practiceFinished:true}),
    ...(complete&&{outcome:hand.outcome??(hand.showdown?undefined:'uncontested')}),
    players,legal:hand&&!complete&&mine&&!mine.leaving?legalActions(hand,memberId):null,
    payouts:complete?hand.payouts.map(p=>{
      const player=hand.players.find(x=>x.id===p.id);
      return {...p,seat:player?.seat,name:player?.name};
    }):[],
    winningHands:winningHands(hand),
    ranks:complete&&hand.showdown?hand.ranks??{}:{},
    showdown:complete&&hand.showdown?hand.players.filter(p=>!p.folded).map(p=>({
      id:p.id,name:p.name,seat:p.seat,hole:p.hole,rank:hand.ranks?.[p.id]
    })):[]};
}
function stopSeat(state,seat,now,reason='leave'){
  seat.leaving=true;
  if(state.hand&&state.hand.street!=='complete'&&state.hand.players.some(p=>p.id===seat.id))
    leaveHand(state.hand,seat.id,now,reason);
}
function collect(state,effects,now){
  const hand=state.hand;
  if(hand?.street==='complete'&&state.nextAt===null){
    // This settlement and the intermission marker commit in the same version-checked batch.
    const payouts=new Map(hand.payouts.map(p=>[p.id,p.amount]));
    const day=cafeDay(hand.finishedAt??now);
    for(const p of hand.players){
      const net=(payouts.get(p.id)??0)-p.contribution;
      if(net!==0)effects.results.push({id:p.id,day,net});
      const seat=state.seats.find(s=>s.id===p.id);
      if(seat)seat.stack=p.stack;
    }
    state.nextAt=now+intermission;
  }
  state.seats=state.seats.filter(s=>{
    const inHand=hand&&hand.street!=='complete'&&hand.players.some(p=>p.id===s.id);
    if(inHand||!s.leaving&&s.stack>0)return true;
    effects.transfers.push({id:s.id,amount:s.stack,join:false});
    return false;
  });
  if(!state.seats.some(s=>!s.leaving))delete state.chat;
  if(hand?.street==='complete'&&state.nextAt<=now){
    state.previousHand=archiveHand(hand,state.handId);
    state.lastBigSeat=hand.blinds.bigSeat;
    state.hand=null;state.handId=null;state.nextAt=null;
  }
  if(!state.hand&&state.seats.length>=2){
    const ordered=[...state.seats].sort((a,b)=>a.seat-b.seat);
    if(ordered.length===2&&Number.isInteger(state.lastBigSeat)){
      const big=ordered.find(s=>s.seat>state.lastBigSeat)??ordered[0];
      state.button=ordered.find(s=>s!==big).seat;
    }else state.button=(ordered.find(s=>s.seat>state.button)??ordered[0]).seat;
    state.blindEpoch??=now;
    const [,bigBlind]=pokerBlinds(state,now);
    state.hand=createHand(ordered.map(({id,seat,stack})=>({id,seat,stack})),state.button,now,bigBlind);
    for(const p of state.hand.players)p.name=ordered.find(s=>s.id===p.id).name;
    state.handId=crypto.randomUUID();
    // Two very short stacks can go all-in posting the blinds.
    if(state.hand.street==='complete')collect(state,effects,now);
  }
}
function dueAt(state){
  const times=state.seats.filter(p=>!p.leaving).map(p=>p.seen+idleLimit);
  if(state.practice)times.push(state.practice.seen+idleLimit);
  if(state.hand){times.push(state.hand.street==='complete'?state.nextAt:state.hand.deadline);}
  return times.length?Math.min(...times):null;
}
function advance(state,effects,now){
  if(state.practice){
    const game=state.practice;
    state.practice=game.seen+idleLimit<=now?null:advancePractice(game,now);
    if(!state.practice&&game.hand.street==='complete'){
      state.practiceRecap={ownerId:game.ownerId,hand:archiveHand(game.hand,game.handId)};
    }
  }
  const hand=state.hand;
  // Resolve expired turns against their original deadlines, also after a long gap without spectators.
  while(hand&&hand.street!=='complete'&&hand.deadline<=now){
    if(!timeout(hand,hand.deadline))throw Error('Unable to advance expired poker turn');
  }
  for(const seat of state.seats){
    if(!seat.leaving&&seat.seen+idleLimit<=now)stopSeat(state,seat,now,'idle');
  }
  collect(state,effects,now);
}
function command(state,cmd,viewer,wallet,now,effects){
  const seat=state.seats.find(s=>s.id===viewer.id);
  if(cmd.command==='chat'){
    requireGame(seat&&!seat.leaving&&state.practice?.ownerId!==viewer.id,'Чат доступен игрокам за этим столом.',403);
    state.chat=[...(state.chat||[]).slice(-39),{id:cmd.requestId,author:viewer.id,name:viewer.name,text:cmd.text.trim(),at:now}];
    state.chatVersion=(state.chatVersion||0)+1;
    seat.seen=now;
    // A chat message must not invalidate an otherwise legal turn already on screen.
    return false;
  }
  if(cmd.command==='join'){
    if(seat){requireGame(!seat.leaving,'Вы уже выходите из-за стола.',409);return false;}
    requireGame(wallet.table_id===null,'Сначала покиньте свой стол.',409);
    requireGame(state.seats.length<10,'За этим столом уже десять игроков.',409);
    requireGame(wallet.balance>0,'Фишки закончились. Следующее начисление будет в новый день по Москве.',409);
    const number=Array.from({length:10},(_,i)=>i).find(i=>!state.seats.some(p=>p.seat===i));
    const amount=Math.min(wallet.balance,dailyChips);
    delete state.practiceRecap;
    state.practice=null;
    state.seats.push({id:viewer.id,name:viewer.name,seat:number,stack:amount,seen:now,leaving:false});
    effects.transfers.push({id:viewer.id,amount,join:true});
  }else if(cmd.command==='practice'){
    requireGame(!state.hand&&(state.seats.length===0||state.seats.length===1&&seat&&!seat.leaving),'За столом уже ждёт другой сотрудник.',409);
    requireGame(!state.practice||state.practice.ownerId===viewer.id,'За этим столом уже тренируется сотрудник.',409);
    if(state.practice)return false;
    delete state.practiceRecap;
    state.practice=startPractice(viewer,now);
  }else if(cmd.command==='stopPractice'){
    if(state.practice?.ownerId!==viewer.id)return false;
    state.practice=null;
  }else if(cmd.command==='leave'){
    const stopped=state.practice?.ownerId===viewer.id;
    if(stopped)state.practice=null;
    if(!seat||seat.leaving)return stopped;
    stopSeat(state,seat,now);
  }else{
    if(state.practice?.ownerId===viewer.id){
      const game=state.practice;
      requireGame(state.revision===cmd.revision&&game.handId===cmd.handId,'Учебная раздача изменилась. Обновите стол.',409);
      requireGame(game.hand.street!=='complete'&&game.hand.actorSeat===0,'Сейчас ход осьминога.',409);
      try{playPractice(game,cmd,now);}catch(error){throw new GameError(error.message);}
      if(seat)seat.seen=now;
      return;
    }
    requireGame(seat&&!seat.leaving,'Чтобы сделать ход, займите место за столом.',403);
    requireGame(state.hand&&state.handId===cmd.handId&&state.revision===cmd.revision,'Раздача или ход уже изменились. Обновите стол.',409);
    requireGame(state.hand.street!=='complete'&&state.hand.actorSeat===seat.seat,'Сейчас ход другого игрока.',409);
    try{act(state.hand,viewer.id,cmd.action,cmd.amount,now);}
    catch(error){throw new GameError(error.message);}
    seat.seen=now;
  }
  collect(state,effects,now);
}
function tableStatements(db,row,state,effects,cmd,viewer,now){
  // A failed compare-and-swap violates a named CHECK and rolls back the whole D1 batch,
  // including cashouts and receipts. Merely checking meta.changes after batch would be too late.
  const starting=cmd?.command==='practice';
  // This write-side predicate also serializes racing starts at different tables for the same employee.
  const available=starting?" AND NOT EXISTS (SELECT 1 FROM poker_tables p WHERE p.id<>? AND json_extract(p.state,'$.practice.ownerId')=?)":'';
  const statements=[
    db.prepare(`UPDATE poker_tables SET version=CASE WHEN version=?${available} THEN version+1 ELSE -1 END,
      state=?,seated=?,phase=?,pot=?,due_at=? WHERE id=?`).bind(row.version,...(starting?[row.id,viewer.id]:[]),JSON.stringify(state),state.seats.length,state.hand?.street??'waiting',state.hand?.pot??0,dueAt(state),row.id)
  ];
  for(const t of effects.transfers){
    statements.push(t.join
      ?db.prepare(`UPDATE poker_wallets SET balance=CASE WHEN table_id IS NULL AND balance>=? THEN balance-? ELSE -1 END,
        table_id=? WHERE member_id=?`).bind(t.amount,t.amount,row.id,t.id)
      :db.prepare(`UPDATE poker_wallets SET balance=CASE WHEN table_id=? THEN balance+? ELSE -1 END,
        table_id=NULL WHERE member_id=?`).bind(row.id,t.amount,t.id));
  }
  if(effects.results.length){
    // A removed employee's anonymous seat has no wallet. Its chips still count for live opponents.
    statements.push(db.prepare(`INSERT INTO poker_achievement_days(member_id,day,wins,net_chips)
      SELECT w.member_id,json_extract(r.value,'$.day'),json_extract(r.value,'$.net')>0,json_extract(r.value,'$.net')
      FROM json_each(?) r JOIN poker_wallets w ON w.member_id=json_extract(r.value,'$.id') WHERE true
      ON CONFLICT(member_id,day) DO UPDATE SET wins=wins+excluded.wins,net_chips=net_chips+excluded.net_chips`)
      .bind(JSON.stringify(effects.results)));
  }
  if(cmd)statements.push(db.prepare('INSERT INTO poker_commands(member_id,request_id,table_id,created_at) VALUES(?,?,?,?)')
    .bind(viewer.id,cmd.requestId,row.id,now));
  if(viewer)statements.push(db.prepare(sqlWallet).bind(viewer.id));
  return statements;
}

export async function pokerRemovalStatements(db,oldId,neutralId,now=Date.now()){
  await resetPokerPeriod(db,now);
  const {results:tables}=await db.prepare('SELECT * FROM poker_tables').all();
  const statements=[];
  for(const row of tables){
    const state=JSON.parse(row.state),seat=state.seats.find(p=>p.id===oldId);
    const hand=state.hand,player=hand?.players.find(p=>p.id===oldId);
    const past=state.previousHand?.players.find(p=>p.id===oldId);
    const ownsPractice=state.practice?.ownerId===oldId;
    const ownsRecap=state.practiceRecap?.ownerId===oldId;
    const wroteChat=state.chat?.some(message=>message.author===oldId);
    if(!seat&&!player&&!past&&!ownsPractice&&!ownsRecap&&!wroteChat)continue;
    if(wroteChat){
      state.chat=state.chat.filter(message=>message.author!==oldId);
      state.chatVersion=(state.chatVersion||0)+1;
    }

    for(const entry of [seat,player,past]){
      if(entry){entry.id=neutralId;entry.name='Удалённый сотрудник';}
    }
    if(ownsPractice)state.practice=null;
    if(ownsRecap)delete state.practiceRecap;
    if(seat)seat.leaving=true;
    const effects={transfers:[],results:[]};
    if(player){
      upgradeHand(hand);
      for(const payout of hand.payouts)if(payout.id===oldId)payout.id=neutralId;
      if(hand.ranks&&Object.hasOwn(hand.ranks,oldId)){
        hand.ranks[neutralId]=hand.ranks[oldId];delete hand.ranks[oldId];
      }
      while(hand.street!=='complete'&&hand.deadline<=now)timeout(hand,hand.deadline);
      // A departed all-in player remains eligible. A funded hand folds,
      // retaining its contribution for the other players and side pots.
      leaveHand(hand,neutralId,now);
    }
    if(seat||player)collect(state,effects,now);
    state.revision++;
    effects.transfers=effects.transfers.filter(t=>t.id!==neutralId);
    statements.push(...tableStatements(db,row,state,effects,null,null,now));
  }
  // A previously uninvolved table may gain the account between our read and
  // the caller's atomic batch, even when no tables existed at the first read.
  // A named CHECK failure asks the caller to retry the entire erasure.
  statements.push(db.prepare(`UPDATE poker_tables SET version=-1 WHERE json_extract(state,'$.practice.ownerId')=? OR json_extract(state,'$.practiceRecap.ownerId')=? OR
    EXISTS(SELECT 1 FROM json_each(state,'$.seats') p WHERE json_extract(p.value,'$.id')=?) OR
    EXISTS(SELECT 1 FROM json_each(state,'$.hand.players') p WHERE json_extract(p.value,'$.id')=?) OR
    EXISTS(SELECT 1 FROM json_each(state,'$.previousHand.players') p WHERE json_extract(p.value,'$.id')=?) OR
    EXISTS(SELECT 1 FROM json_each(state,'$.chat') c WHERE json_extract(c.value,'$.author')=?)`)
    .bind(oldId,oldId,oldId,oldId,oldId,oldId));
  return statements;
}

async function update(db,id,viewer,cmd,now){
  for(let tries=0;tries<12;tries++){
    const rowQuery=viewer?db.prepare(`SELECT t.*,
      CASE WHEN t.phase='waiting' AND json_extract(t.state,'$.practice.ownerId') IS NULL
        THEN (SELECT p.id FROM poker_tables p WHERE p.id<>t.id AND json_extract(p.state,'$.practice.ownerId')=?
          AND json_extract(p.state,'$.practice.seen')>?) END AS practice_elsewhere
      FROM poker_tables t WHERE t.id=?`).bind(viewer.id,now-idleLimit,id)
      :db.prepare('SELECT * FROM poker_tables WHERE id=?').bind(id);
    const queries=[rowQuery];
    if(viewer)queries.push(db.prepare(sqlWallet).bind(viewer.id));
    if(cmd)queries.push(db.prepare('SELECT table_id FROM poker_commands WHERE member_id=? AND request_id=?').bind(viewer.id,cmd.requestId));
    if(cmd?.command==='practice')queries.push(db.prepare("SELECT id,json_extract(state,'$.practice.seen') AS seen FROM poker_tables WHERE id<>? AND json_extract(state,'$.practice.ownerId')=?").bind(id,viewer.id));
    const result=await db.batch(queries);
    const row=result[0].results[0];
    if(!row){await ensureTables(db);continue;}
    const state=JSON.parse(row.state),effects={transfers:[],results:[]};
    const liveUpgraded=upgradeHand(state.hand),practiceUpgraded=upgradeHand(state.practice?.hand);
    const upgraded=liveUpgraded||practiceUpgraded;
    let wallet=viewer?await walletForDay(db,viewer.id,now,result[1]?.results[0]):null,error=null;
    const receipt=result[2]?.results[0],training=viewer&&state.practice?.ownerId===viewer.id?state.practice:null;
    const due=upgraded?dueAt(state):row.due_at;
    const expired=(due!==null&&due<=now)||(training&&practiceDue(training)<=now);
    if(cmd?.command==='practice'&&!receipt&&result[3]?.results.length){
      const other=result[3].results[0];
      if(other.seen+idleLimit<=now){await update(db,other.id,null,null,now);continue;}
      throw new GameError('У вас уже открыта тренировка за другим столом.',409);
    }
    if(expired){advance(state,effects,now);state.revision++;}
    const mine=viewer&&state.seats.find(p=>p.id===viewer.id);
    const seatPulse=mine&&!mine.leaving&&mine.seen+heartbeat<=now;
    const practicePulse=viewer&&state.practice?.ownerId===viewer.id&&state.practice.seen+heartbeat<=now;
    if(seatPulse)mine.seen=now;
    if(practicePulse)state.practice.seen=now;
    const pulse=seatPulse||practicePulse;
    let applied=null;
    if(cmd){
      if(receipt&&receipt.table_id!==id)throw new GameError('Такой запрос уже был обработан за другим столом.',409);
      if(!receipt){
        // Flush timed-out state and any wallet transfers before validating the player's command.
        if(!expired){
          try{
            const changed=command(state,cmd,viewer,wallet,now,effects);
            if(changed!==false)state.revision++;
            applied=cmd;
          }
          catch(e){if(!(e instanceof GameError))throw e;error=e;}
        }
      }
    }
    if(upgraded&&!expired&&!applied)state.revision++;
    if(expired||pulse||applied||upgraded){
      try{
        const writes=await db.batch(tableStatements(db,row,state,effects,applied,viewer,now));
        if(viewer)wallet=writes.at(-1).results[0];
      }catch(e){
        const details=String(e?.message)+' '+String(e?.cause?.message??'');
        if(/poker_table_version|poker_wallet_balance|UNIQUE constraint failed: poker_commands/i.test(details))continue;
        throw e;
      }
      if(cmd&&expired&&!receipt)continue;
    }
    if(error)throw error;
    return viewer?{...baseView(wallet,now),table:view(id,state,viewer.id,row.practice_elsewhere,now)}:null;
  }
  throw new GameError('Состояние стола изменилось. Повторите запрос.',409);
}
async function commandBody(req){
  requireGame(/application\/json/i.test(req.headers.get('content-type')||''),'Требуется JSON.',415);
  requireGame(!(+req.headers.get('content-length')>2048),'Слишком большой запрос.',413);
  const reader=req.body?.getReader();
  requireGame(reader,'Требуется действие.');
  const chunks=[];let length=0;
  try{
    for(;;){
      const {value,done}=await reader.read();if(done)break;
      length+=value.byteLength;
      if(length>2048){await reader.cancel();throw new GameError('Слишком большой запрос.',413);}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(length);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let b;try{b=JSON.parse(new TextDecoder().decode(bytes));}catch{throw new GameError('Некорректный JSON.');}
  requireGame(b&&['join','leave','act','practice','stopPractice','invite','chat'].includes(b.command),'Неизвестное действие.');
  requireGame(typeof b.requestId==='string'&&/^[A-Za-z0-9_-]{8,80}$/.test(b.requestId),'Некорректный идентификатор запроса.');
  if(b.command==='chat')requireGame(typeof b.text==='string'&&b.text.trim().length>0&&b.text.length<=400,'Введите сообщение до 400 символов.');
  if(b.command==='act'){
    requireGame(typeof b.handId==='string'&&b.handId.length<=80&&Number.isSafeInteger(b.revision)&&b.revision>=0,'Не указана текущая раздача.');
    requireGame(['fold','check','call','raise','allin'].includes(b.action),'Неизвестный ход.');
    if(b.action==='raise')requireGame(Number.isSafeInteger(b.amount)&&b.amount>0,'Укажите размер ставки фишками.');
  }
  requireGame(Number.isInteger(b.table)&&b.table>=1&&b.table<=3,'Такого стола нет.',404);
  return b;
}
async function invite(env,db,id,viewer,cmd,now,origin,send){
  const previous=await db.prepare('SELECT table_id FROM poker_commands WHERE member_id=? AND request_id=?').bind(viewer.id,cmd.requestId).first();
  if(previous)requireGame(previous.table_id===id,'Такой запрос уже был обработан за другим столом.',409);
  const result=await update(db,id,viewer,null,now);
  if(previous)return {...result,invited:true};
  requireGame(result.myTable===id,'Сначала сядьте за этот стол.',403);
  const marker='poker-invite/'+viewer.id+'/'+Math.floor(now/60000);
  const claim=await db.prepare('INSERT OR IGNORE INTO poker_commands(member_id,request_id,table_id,created_at) VALUES(?,?,?,?)')
    .bind(viewer.id,cmd.requestId,id,now).run();
  if(!claim.meta.changes)return {...result,invited:true};
  let rate=null;
  try{
    [,rate]=await db.batch([
      db.prepare('DELETE FROM settings WHERE id LIKE ? AND id<>?').bind('poker-invite/'+viewer.id+'/%',marker),
      db.prepare('INSERT OR IGNORE INTO settings(id) VALUES(?)').bind(marker)
    ]);
    requireGame(rate.meta.changes===1,'Приглашение уже отправлено. Повторите через минуту.',429);
    requireGame(await deliverPokerInvite(env,origin,viewer,id,send),'Системные уведомления недоступны.',503);
    return {...result,invited:true};
  }catch(error){
    const cleanup=[db.prepare('DELETE FROM poker_commands WHERE member_id=? AND request_id=?').bind(viewer.id,cmd.requestId)];
    if(rate?.meta.changes===1)cleanup.push(db.prepare('DELETE FROM settings WHERE id=?').bind(marker));
    await db.batch(cleanup);throw error;
  }
}
export async function pokerService(req,env,viewer,now=Date.now(),send=fetch){
  try{
    requireGame(viewer?.id&&viewer.staff_access&&['brew','fest'].includes(viewer.active_format)&&!['assistant','removed'].includes(viewer.role),'Игра доступна одобренным сотрудникам.',403);
    requireGame(['GET','POST'].includes(req.method),'Метод не поддерживается.',405);
    const param=new URL(req.url).searchParams.get('table');
    requireGame(param===null||/^[1-3]$/.test(param),'Такого стола нет.',404);
    const window=pokerDealerWindow(now);
    if(window.paused){
      const notice={...window,serverNow:now,message:pokerDealerAway,tables:[]};
      return req.method==='POST'?response({...notice,error:pokerDealerAway},423):response(notice);
    }
    const cmd=req.method==='POST'?await commandBody(req):null;
    const id=cmd?.table??(param?Number(param):null), db=env.DB;
    await resetPokerPeriod(db,now);
    if(cmd?.command==='invite')return response(await invite(env,db,id,viewer,cmd,now,new URL(req.url).origin,send));
    if(id)return response(await update(db,id,viewer,cmd,now));
    const listing=db.prepare(`SELECT id,seated,phase,pot,due_at,
      json_extract(state,'$.practice.ownerId') AS instructor_for FROM poker_tables ORDER BY id`);
    let [{results:tables},walletRows]=await db.batch([listing,db.prepare(sqlWallet).bind(viewer.id)]);
    let wallet=await walletForDay(db,viewer.id,now,walletRows.results[0]);
    if(tables.length<3){await ensureTables(db);({results:tables}=await listing.all());}
    const due=tables.filter(t=>t.due_at!==null&&t.due_at<=now);
    if(due.length){
      await Promise.all(due.map(t=>update(db,t.id,null,null,now)));
      [{results:tables},wallet]=await Promise.all([listing.all(),db.prepare(sqlWallet).bind(viewer.id).first()]);
    }
    const myPracticeTable=tables.find(t=>t.instructor_for===viewer.id)?.id??null;
    const rating=await pokerRating(db,viewer,now);
    return response({...baseView(wallet,now),myPracticeTable,ratingPeriod:rating.period,rating:rating.entries,tables:tables.map(({id,seated,phase,pot,instructor_for})=>({
      id,seated,phase,pot,practiceAvailable:phase==='waiting'&&(!instructor_for||instructor_for===viewer.id)&&
        (!myPracticeTable||myPracticeTable===id)&&(seated===0||seated===1&&wallet.table_id===id)
    }))});
  }catch(e){
    if(e instanceof GameError)return response({error:e.message},e.status);
    throw e;
  }
}
