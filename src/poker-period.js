import {cafeDay,dayDelta,taskUnix} from './shared.js';
import {archiveHand} from './poker-engine.js';

export function lastPokerReset(day){
  const month=day.slice(0,7),number=Number(day.slice(8));
  if(number>=30)return month+'-30';
  if(number>=15)return dayDelta(day,1).endsWith('-01')?day:month+'-15';
  const previousEnd=dayDelta(month+'-01',-1);
  return previousEnd.slice(0,8)+Math.min(Number(previousEnd.slice(8)),30);
}

export function pokerDealerWindow(now){
  const day=cafeDay(now),month=day.slice(0,7);
  const nextMonth=dayDelta(month+'-28',4).slice(0,7);
  const second=lastPokerReset(dayDelta(nextMonth+'-01',-1));
  const nextReset=day<month+'-15'?month+'-15':day<second?second:nextMonth+'-15';
  const resumesAt=taskUnix(nextReset,'00:00'),breakAt=resumesAt-15*60000;
  return {breakAt,resumesAt,paused:now>=breakAt};
}

export async function resetPokerPeriod(db,now=Date.now()){
  const day=cafeDay(now),boundary=lastPokerReset(day);
  const due='id=1 AND activated_on<=? AND reset_on<?';
  const args=[boundary,boundary];
  const clock=await db.prepare('SELECT activated_on,reset_on FROM poker_calendar WHERE id=1').first();
  if(boundary<clock.activated_on||boundary<=clock.reset_on)return;
  // Tables, off-table balances and the period marker must change as one transaction.
  // Version checks also invalidate in-flight cashouts and preserve the last completed hand.
  const guard='EXISTS(SELECT 1 FROM poker_calendar WHERE '+due+')';
  for(let attempt=0;attempt<12;attempt++){
    const {results}=await db.prepare('SELECT id,state,version FROM poker_tables').all();
    const tables=results.map(row=>{
      const old=JSON.parse(row.state),last=old.hand?.street==='complete'?archiveHand(old.hand,old.handId):old.previousHand;
      const clean={seats:[],hand:null,handId:null,revision:old.revision+1,button:-1,nextAt:null,...(last&&{previousHand:last})};
      return db.prepare("UPDATE poker_tables SET version=CASE WHEN version=? THEN version+1 ELSE -1 END,state=?,seated=0,phase='waiting',pot=0,due_at=NULL WHERE id=? AND "+guard)
        .bind(row.version,JSON.stringify(clean),row.id,...args);
    });
    try{
      await db.batch([...tables,
        db.prepare('UPDATE poker_wallets SET balance=0,table_id=NULL,daily_day=? WHERE '+guard).bind(boundary,...args),
        db.prepare('UPDATE poker_calendar SET reset_on=? WHERE '+due).bind(boundary,...args)
      ]);
      return;
    }catch(error){
      if(attempt===11||!String(error?.message).includes('poker_table_version'))throw error;
    }
  }
}
