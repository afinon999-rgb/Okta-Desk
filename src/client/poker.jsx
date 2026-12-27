import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,ChevronRight,Coins,History,Info,MessagesSquare,Send,LogOut,Spade,Trophy,UserPlus,Users} from 'lucide-react';
import {Dialog,FormError,IconButton} from './ui.jsx';
import {apiWithTimeout} from './api.js';
import {parseRoute} from './navigation.js';
import {plural,pokerDealerAway} from '../shared.js';

const chips=new Intl.NumberFormat('ru-RU');
const format=value=>chips.format(value??0);
const chipCount=value=>format(value)+' '+plural(value,['фишка','фишки','фишек']);
const octopus='/photos/okta-octopus.webp';
const phases={waiting:'Ожидание игроков',preflop:'Префлоп',flop:'Флоп',turn:'Тёрн',river:'Ривер',complete:'Раздача завершена'};
const suits={s:['♠','пики'],c:['♣','трефы'],d:['♦','бубны'],h:['♥','черви']};
const ranks={A:'Туз',K:'Король',Q:'Дама',J:'Валет',T:'10'};
const buyIn=wallet=>Math.min(wallet,1500);
const actionLabels={smallBlind:'Малый блайнд',bigBlind:'Большой блайнд',fold:'Пас',check:'Чек',call:'Колл',bet:'Ставка',raise:'Повышение',allin:'Олл-ин'};
const autoReasons={timeout:'По таймеру',idle:'Игрок отсутствует',leave:'При выходе'};
const actionTime=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
function describeAction(event){
  const label=actionLabels[event.action];
  if(event.action==='allin'&&event.wager==='raise')return label+' · повышение до '+format(event.total);
  if(event.action==='allin'&&event.wager==='call')return label+' · колл '+format(event.amount);
  if(event.action==='allin'&&event.wager==='bet')return label+' · ставка '+format(event.amount);
  if(event.action==='raise')return label+' до '+format(event.total);
  const amount=event.amount>0?' · '+format(event.amount):'';
  return label+amount+(event.reason==='blind'&&event.allIn?' · олл-ин':'');
}

// Only one poll is in flight. A reply that predates an action cannot rewind the table.
function usePoker(tableId){
  const [state,setState]=useState(null),[networkError,setNetworkError]=useState(''),[actionError,setActionError]=useState('');
  const [busy,setBusy]=useState(false),[checking,setChecking]=useState(false);
  const alive=useRef(true),writing=useRef(false),generation=useRef(0),refresh=useRef(null),uncertain=useRef(null),offset=useRef(0);
  const dealerWindow=useRef(null);
  const accept=useCallback((next,sent)=>{
    offset.current=next.serverNow-(sent+Date.now())/2;
    const before=dealerWindow.current?.table;
    if(before&&(before.handId!==next.table?.handId||before.actorSeat!==next.table?.actorSeat||before.phase!==next.table?.phase||before.deadline!==next.table?.deadline))setActionError('');
    dealerWindow.current=next;
    setState(previous=>{
      if(previous&&previous.paused===next.paused&&previous.breakAt===next.breakAt&&previous.wallet===next.wallet&&previous.lastDailyDay===next.lastDailyDay&&previous.myTable===next.myTable&&previous.myPracticeTable===next.myPracticeTable){
        if(next.paused)return previous;
        if(next.table&&previous.table?.id===next.table.id&&previous.table.chatVersion===next.table.chatVersion&&previous.table.revision===next.table.revision&&previous.table.practice===next.table.practice&&previous.table.practiceAvailable===next.table.practiceAvailable&&previous.table.blinds?.join('/')===next.table.blinds?.join('/'))return previous;
        if(!next.table&&previous.ratingPeriod===next.ratingPeriod&&JSON.stringify(previous.rating)===JSON.stringify(next.rating)&&previous.tables?.length===next.tables.length&&previous.tables.every((t,i)=>t.seated===next.tables[i].seated&&t.phase===next.tables[i].phase&&t.practiceAvailable===next.tables[i].practiceAvailable))return previous;
      }
      return next;
    });
    setChecking(false);setNetworkError('');
  },[]);
  useEffect(()=>{
    let timer,request,failures=0;
    let active=true;
    alive.current=true;
    const path='poker'+(tableId?'?table='+tableId:'');
    function schedule(){
      if(!active)return;
      window.clearTimeout(timer);
      const now=Date.now()+offset.current,windowInfo=dealerWindow.current;
      const delay=windowInfo&&now>=windowInfo.breakAt&&now<windowInfo.resumesAt?
        windowInfo.resumesAt-now+30:Math.min(15000,(tableId?1250:7000)*2**Math.min(4,failures));
      if(!document.hidden)timer=window.setTimeout(poll,delay);
    }
    async function poll(){
      if(!active||document.hidden||request)return;
      if(writing.current){schedule();return;}
      const current=generation.current,sent=Date.now();
      const read=request=apiWithTimeout(path,undefined,8000);
      try {
        const next=await read.result;
        if(active&&current===generation.current){accept(next,sent);failures=0;}
      }catch(e){
        if(active&&current===generation.current){setNetworkError(e.message);failures++;}
      }finally{if(read===request){request=null;schedule();}}
    }
    function wake(){
      window.clearTimeout(timer);
      if(document.hidden)return;
      // Supersede a poll started before a command or a long background pause.
      // Its rejection/finally must not cancel the fresh poll or its timer.
      if(request){generation.current++;request.abort();request=null;}
      poll();
    }
    refresh.current=wake;wake();
    document.addEventListener('visibilitychange',wake);window.addEventListener('online',wake);
    return ()=>{active=false;alive.current=false;generation.current++;window.clearTimeout(timer);request?.abort();refresh.current=null;
      document.removeEventListener('visibilitychange',wake);window.removeEventListener('online',wake);};
  },[tableId,accept]);
  // An open table also closes on time when the next poll is delayed or offline.
  useEffect(()=>{
    if(!state?.breakAt||state.paused)return;
    const pause=()=>setState(current=>current?.breakAt===state.breakAt?
      {paused:true,breakAt:state.breakAt,resumesAt:state.resumesAt,message:pokerDealerAway,tables:[]}:current);
    const timer=window.setTimeout(pause,Math.max(0,state.breakAt-Date.now()-offset.current));
    return ()=>window.clearTimeout(timer);
  },[state?.breakAt,state?.paused,state?.resumesAt]);
  async function command(payload){
    if(writing.current||!alive.current||checking&&payload.command==='act')return false;
    if(state?.paused||state?.breakAt<=Date.now()+offset.current){refresh.current?.();return false;}
    if(payload.command==='act'&&state?.table?.deadline&&Date.now()+offset.current>=state.table.deadline){
      setActionError('Время хода истекло. Обновляем стол.');refresh.current?.();return false;
    }
    const target=payload.table??tableId;
    const signature=JSON.stringify({...payload,table:target}),previous=uncertain.current;
    const requestId=previous?.signature===signature?previous.requestId:crypto.randomUUID();
    uncertain.current={signature,requestId};
    generation.current++;writing.current=true;setBusy(true);setActionError('');
    const sent=Date.now();
    try{
      const next=await apiWithTimeout('poker',{...payload,table:target,requestId},8000).result;
      if(!alive.current)return false;
      uncertain.current=null;
      if(target===tableId)accept(next,sent);
      return true;
    }catch(e){
      if(alive.current){
        if(e.status>=400&&e.status<500)uncertain.current=null;
        if(payload.command==='act')setChecking(true);
        setActionError(e.message);
      }
      return false;
    }
    finally{writing.current=false;if(alive.current){setBusy(false);refresh.current?.();}}
  }
  return {state,networkError,actionError,busy,checking,command,refresh:()=>refresh.current?.(),offset:offset.current};
}
function PlayingCard({code,small=false,highlight=false}){
  if(!code)return <span className={'pk-card pk-empty'+(small?' small':'')} aria-hidden="true"/>;
  const face=code.slice(0,-1),suit=code.slice(-1),[symbol,label]=suits[suit]||['',''];
  return <span className={'pk-card'+(small?' small':'')+('hd'.includes(suit)?' red':'')+(highlight?' pk-card-key':'')} data-face={face==='T'?'10':face} role="img" aria-label={(ranks[face]||face)+' '+label}>
    <b aria-hidden="true">{face==='T'?'10':face}</b><span aria-hidden="true">{symbol}</span>
  </span>;
}
function GameRules({onClose}){
  return <Dialog title="Как играть" onClose={onClose}><div className="pk-rules">
    <p>15-го и 30-го числа каждого месяца в 00:00 по Москве игровой баланс и фишки за столами обнуляются. В феврале второй сброс проходит в последний день месяца. В день сброса начисления нет. В остальные дни начисляется по 1 500 фишек, включая пропущенные дни текущего периода после первого входа. За стол можно взять до 1 500 фишек.</p>
    <p>Накануне сброса в 23:45 по Москве игровые столы и тренировка закрываются до полуночи.</p>
    <p>Для тренировки осьминог сыграет с вами один на один. Каждый начинает с 1 500 учебных фишек. Ваш обычный баланс сохраняется. Тренировка заканчивается, когда один из игроков теряет все учебные фишки или коллега садится за этот стол.</p>
    <p>Раздача начинается от двух игроков. Каждый получает две закрытые карты. На стол по очереди выходят три карты флопа, тёрн и ривер. В обычной игре блайнды начинаются с 40 и 80 фишек. Каждые пять минут большой блайнд растёт: 80, 160, 320, 640, затем 1 000; малый равен половине. Новый уровень действует со следующей раздачи. В тренировке блайнды остаются 10 и 20.</p>
    <p>На ход даётся 17 секунд. Можно пропустить ход без ставки, уравнять, повысить или сбросить карты. По таймеру дилер делает чек, если это возможно, иначе пас. После 90 секунд отсутствия ваше место освобождается, когда раздача завершена.</p>
    <p>Банк забирает последний оставшийся игрок или лучшая комбинация из пяти карт при вскрытии. При равенстве комбинаций банк делится.</p>
    <p><strong>Комбинации по возрастанию</strong><br/>Старшая карта, пара, две пары, тройка, стрит, флеш, фулл-хаус, каре, стрит-флеш. Старший стрит-флеш — роял-флеш.</p>
  </div></Dialog>;
}
function PokerLobby({state,open,showRules,command,busy}){
  const practiceTable=state.myPracticeTable??state.tables.find(t=>t.practiceAvailable)?.id;
  async function practice(){
    if(state.myPracticeTable!=null)open(state.myPracticeTable);
    else if(practiceTable!=null&&await command({command:'practice',table:practiceTable}))open(practiceTable);
  }
  return <div className="pk-lobby">
    <div className="pk-welcome">
      <div><span className="pk-wallet-label"><Coins size={17}/>Ваши фишки</span><strong className="pk-wallet-number">{format(state.wallet)}</strong>
        <small>1 500 в день, кроме дня сброса</small><button type="button" className="pk-rules-link" onClick={showRules}><Info size={16}/>Как играть</button></div>
      <span className="pk-chip-stack" aria-hidden="true"><Spade size={18}/></span>
    </div>
    <section className="pk-training">
      <img src={octopus} alt="" decoding="async"/>
      <div><h2>Один на один с осьминогом</h2><p>По 1 500 учебных фишек. Ваш основной баланс сохраняется.</p>
        <button type="button" disabled={busy||practiceTable==null} onClick={practice}>
          {state.myPracticeTable!=null?'Продолжить тренировку':practiceTable!=null?'Начать тренировку':'Нет свободного стола'}<ChevronRight size={17}/>
        </button>
      </div>
    </section>
    <section className="pk-tables" aria-label="Игровые столы"><header><h2>Игровые столы</h2><small>Окта-Брю и Окта-Фест</small></header>
      {state.tables.map(t=>{
        const mine=state.myTable===t.id;
        return <button type="button" key={t.id} className={'pk-table-link'+(mine?' mine':'')} onClick={()=>open(t.id)}>
          <span aria-hidden="true" className="pk-table-symbol"><Spade size={20}/></span>
          <span className="pk-table-name"><strong>Стол {t.id}</strong><small>{state.myPracticeTable===t.id?'Ваша тренировка':mine?'Вы за столом':t.seated===10?'Все места заняты':t.phase==='waiting'?'Ожидание игроков':'Идёт игра'}</small></span>
          <span className="pk-capacity" aria-label={'Игроков '+t.seated+' из 10'}><Users size={15}/>{t.seated}/10</span><ChevronRight size={17}/>
        </button>;
      })}
      <div className="pk-rating"><header><Trophy size={17}/><strong>Рейтинг периода</strong><small>Победы · чистый результат</small></header>
        {state.rating?.length?<ol>{state.rating.map(player=><li key={player.id} className={player.own?'mine':''}>
          <span className="pk-rating-place">{player.rank}</span><strong>{player.own?'Вы':player.name}</strong>
          <span>{player.wins} {plural(player.wins,['победа','победы','побед'])}</span>
          <b className={player.netChips<0?'negative':''}>{player.netChips>0?'+':''}{format(player.netChips)}</b>
        </li>)}</ol>:<p>Первые результаты появятся после завершения раздач.</p>}
      </div>
    </section>
  </div>;
}
function TurnPanel({table,offset,status,actor,player,canAct,command,busy,error,checking,refresh,onExpired}){
  const deadline=actor&&table.deadline>0?table.deadline:null;
  const seconds=Math.ceil((table.turnMs||17000)/1000);
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    if(deadline===null)return;
    let id;
    function sync(){
      window.clearTimeout(id);
      if(document.hidden)return;
      const at=Date.now(),left=deadline-offset-at;
      setNow(at);
      if(left>0)id=window.setTimeout(sync,(left%1000||1000)+5);
    }
    sync();document.addEventListener('visibilitychange',sync);
    return ()=>{window.clearTimeout(id);document.removeEventListener('visibilitychange',sync);};
  },[deadline,offset]);
  const remaining=deadline===null?null:Math.max(0,Math.min(seconds,Math.ceil((deadline-offset-now)/1000)));
  const expired=remaining===0;
  const refreshed=useRef(null);
  React.useLayoutEffect(()=>{
    if(expired&&refreshed.current!==deadline){
      refreshed.current=deadline;
      onExpired(deadline);
      refresh();
    }
  },[expired,deadline,refresh,onExpired]);
  return <><div className={'pk-turn-heading'+(canAct&&!expired?' your-turn':'')}>
    <strong aria-live="polite">{expired?'Время хода истекло':checking?'Уточняем результат хода…':status}</strong>
    {remaining!==null&&<span className={'pk-clock'+(remaining<=5?' urgent':'')} role="timer" aria-live="off" aria-label={'Осталось '+remaining+' с из '+seconds+' с'}>
      <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true"><circle className="pk-clock-track" cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="7.5" pathLength="100" strokeDasharray={(remaining*100/seconds)+' 100'}/></svg>
      {remaining} с</span>}
  </div>{player&&table.handId&&<TurnActions table={table} player={player} command={command} busy={busy||checking||!canAct||expired} expired={expired||!canAct} error={error}/>}</>;
}
function LatestAction({event,previous,replaying,open}){
  if(!event)return null;
  return <button type="button" className="pk-latest" onClick={open} aria-haspopup="dialog">
    <span className="pk-latest-copy"><small>{previous?'Предыдущая раздача':replaying?'Ходы за столом':'Последнее действие'}</small><span aria-live="polite" aria-atomic="true"><b>{event.name}</b> · {describeAction(event)}{autoReasons[event.reason]&&' · '+autoReasons[event.reason].toLowerCase()}</span></span>
    <span className="pk-history-link"><History size={17} aria-hidden="true"/>История<ChevronRight size={14} aria-hidden="true"/></span>
  </button>;
}
const myPayout=(p,viewerId)=>p.own===true||typeof viewerId==='string'&&p.id===viewerId;
function resultTitle(result,viewerId){
  if(result.outcome==='split')return 'Банк разделён';
  if(result.outcome==='sidePots')return 'Победители банков';
  if(result.payouts.length===1&&myPayout(result.payouts[0],viewerId))return 'Вы выиграли';
  return result.payouts.length===1?'Победитель раздачи':'Победители раздачи';
}
// The server orders made cards before kickers for every winning five.
const madeCount={'Старшая карта':1,'Пара':2,'Две пары':4,'Тройка':3,'Сет':3,'Каре':4};
const rankNames={
  '2':'двойки','3':'тройки','4':'четвёрки','5':'пятёрки','6':'шестёрки','7':'семёрки',
  '8':'восьмёрки','9':'девятки',T:'десятки',J:'валеты',Q:'дамы',K:'короли',A:'тузы'
};
function combination(hand){
  const face=rankNames[hand.cards[0]?.[0]];
  if(hand.rank==='Две пары')return 'Две пары · '+face+' и '+rankNames[hand.cards[2][0]];
  if(hand.rank==='Фулл-хаус')return 'Фулл-хаус · '+face+' и '+rankNames[hand.cards[3][0]];
  if(['Пара','Тройка','Сет','Каре'].includes(hand.rank))return hand.rank+' · '+face;
  return hand.rank;
}
function WinningFive({hand}){
  const count=madeCount[hand.rank]??5;
  return <span className="pk-winning-five" role="group" aria-label={'Победная пятёрка · '+combination(hand)}>
    {hand.cards.map((code,i)=><PlayingCard key={code} code={code} small highlight={i<count}/>)}
  </span>;
}
function HandResult({result,viewerId,caption}){
  const hands=result.winningHands||[];
  const shared=hands.length>1&&hands.every(hand=>hand.cards.join()===hands[0].cards.join())?hands[0]:null;
  const sidePots=hands.some(hand=>hand.pots.some(pot=>pot.index>0));
  return <div className="pk-result" role="status" aria-atomic="true">
    <div className="pk-result-heading"><Trophy size={16} aria-hidden="true"/><h3>{caption||resultTitle(result,viewerId)}</h3></div>
    <ul>{result.payouts.map(p=>{
      const hand=hands.find(w=>w.seat===p.seat);
      const rank=hand?combination(hand):(p.rank||result.ranks?.[p.id]);
      return <li key={p.id??p.seat} className="pk-winner-row">
        <strong>{p.name||'Игрок'}{myPayout(p,viewerId)&&' · вы'}</strong>
        <b className="pk-award"><Coins size={13} aria-hidden="true"/><span aria-label={chipCount(p.amount)}>+{format(p.amount)}</span></b>
        {rank&&!shared&&<span className="pk-winning-rank">{rank}</span>}
        {hand&&!shared&&<WinningFive hand={hand}/>}
        {sidePots&&hand&&<small className="pk-pot-shares">{hand.pots.map(pot=>
          (pot.index===0?'Основной банк':'Побочный банк №'+pot.index)+' · '+chipCount(pot.amount)).join(' / ')}</small>}
      </li>;
    })}</ul>
    {shared&&<div className="pk-shared-five"><strong>{combination(shared)} на столе</strong><WinningFive hand={shared}/></div>}
    {result.outcome==='uncontested'&&<small className="pk-fold-result">Остальные игроки сбросили карты</small>}
  </div>;
}
function LastHand({hand,open}){
  const winners=hand.payouts.map(p=>p.name||'Игрок').join(', ');
  const hands=hand.winningHands||[];
  const rank=hands.length===1?combination(hands[0]):hand.outcome==='split'?'Банк разделён':hand.outcome==='sidePots'?'Распределение банков':null;
  return <button type="button" className="pk-last-result" onClick={open} aria-haspopup="dialog">
    <Trophy size={18} aria-hidden="true"/><span><small>Итог прошлой раздачи</small>
      <strong>{winners}</strong>{rank&&<span>{rank}</span>}</span><ChevronRight size={17} aria-hidden="true"/>
  </button>;
}
function ActionHistory({table,viewerId,onClose,initialHand}){
  const current=table.handId?table:null,previous=table.previousHand;
  const [selected,setSelected]=useState(()=>initialHand??current?.handId??previous?.handId);
  const displayed=previous&&selected===previous.handId?previous:(current||previous);
  const events=displayed?.actions||[];
  const groups=[];
  for(let i=events.length-1;i>=0;i--){
    const e=events[i];
    if(groups.at(-1)?.street!==e.street)groups.push({street:e.street,items:[]});
    groups.at(-1).items.push(e);
  }
  return <Dialog title="История раздачи" onClose={onClose}>
    <div className="pk-history">
      {table.legal&&<button type="button" className="pk-history-turn" onClick={onClose}><strong aria-live="polite">Ваш ход</strong><span>К игре<ChevronRight size={15}/></span></button>}
      {current&&previous?<div className="pk-history-switch" data-swipe-tabs role="group" aria-label="Выбор раздачи">
        <button type="button" aria-pressed={current===displayed} onClick={()=>setSelected(current.handId)}>Текущая</button>
        <button type="button" aria-pressed={previous===displayed} onClick={()=>setSelected(previous.handId)}>Предыдущая</button>
      </div>:previous&&<p>Предыдущая раздача</p>}
      {displayed?.payouts?.length>0&&<HandResult result={displayed} viewerId={viewerId}/>}
      {groups.map(({street,items})=><section key={street}><h3>{phases[street]}</h3>
        <ol>{items.map(e=><li key={e.seq}><div><strong>{e.name}</strong>{autoReasons[e.reason]&&<small>{autoReasons[e.reason]}</small>}</div>
          <div><b>{describeAction(e)}</b>{Number.isFinite(e.at)&&<time dateTime={new Date(e.at).toISOString()}>{actionTime.format(e.at)}</time>}</div>
        </li>)}</ol>
      </section>)}
      {!groups.length&&<p>В этой раздаче пока нет действий.</p>}
      {events[0]?.seq>1&&<p>Показаны последние {events.length} действий раздачи.</p>}
    </div>
  </Dialog>;
}
function seatState(player){
  if(player.leaving)return 'Уходит';
  if(player.waiting)return 'Ожидает';
  if(player.folded)return 'Пас';
  if(player.allIn)return 'Олл-ин';
  return '';
}
const seatColumns=[[],[2],[1,3],[0,2,4],[0,1,3,4],[0,1,2,3,4]];
const shortActions={smallBlind:'МБ',bigBlind:'ББ',raise:'Рейз'};
function SeatBadge({event,latest}){
  const allIn=event.action==='allin'||event.allIn;
  const timeout=event.reason==='timeout'||event.reason==='idle';
  const title=[describeAction(event),autoReasons[event.reason],phases[event.street]].filter(Boolean).join(' · ');
  const label=allIn?'Олл-ин':timeout&&event.action==='fold'?'Автопас':timeout&&event.action==='check'?'Авточек':shortActions[event.action]||actionLabels[event.action];
  const value=event.action==='raise'?'до '+format(event.total):event.amount>0?'+'+format(event.amount):'';
  return <span className={'pk-seat-badge action-'+(allIn?'allin':event.action)+(latest?' latest':'')} aria-label={(latest?'Последнее действие · ':'')+title} title={title}>
    <span>{label}</span>{value&&<b>{value}</b>}
  </span>;
}
function SeatRow({players,table,viewer,bySeat,latest}){
  const columns=seatColumns[players.length];
  return <div className="pk-seats" data-occupied={players.length}>{Array.from({length:5},(_,index)=>{
    const player=players[columns.indexOf(index)];
    if(!player)return <span className="pk-seat vacant" key={'free'+index} aria-hidden="true"><i/></span>;
    const active=player.seat===table.actorSeat&&table.phase!=='complete'&&table.deadline>0;
    const event=player.waiting?null:bySeat.get(player.seat);
    const mySeat=player.id===viewer.id;
    const prize=table.phase==='complete'&&table.payouts.find(p=>p.id===player.id);
    return <div key={player.id} className={'pk-seat'+(active?' active':'')+(player.folded?' folded':'')+(player.id===viewer.id?' me':'')} title={player.name+' · '+format(player.stack)}>
      {player.seat===table.dealerSeat&&<i className="pk-button-chip" title="Баттон" aria-label="Баттон">D</i>}
      <span className="pk-seat-name">{mySeat?'Вы':player.name}</span>
      <small>{active?(mySeat?'Ваш ход':'Ходит'):(event&&!player.leaving?format(player.stack):seatState(player)||format(player.stack))}</small>
      {prize?<span className="pk-seat-badge pk-prize" role="img" aria-label={'Из банка '+chipCount(prize.amount)} title={'Из банка '+chipCount(prize.amount)}>
        <Trophy size={12} aria-hidden="true"/><b aria-hidden="true">{format(prize.amount)}</b>
      </span>:event&&<SeatBadge key={event.seq} event={event} latest={latest===event}/>}
    </div>;
  })}</div>;
}
function TableSurface({table,viewer,bySeat,latest}){
  // Rotate the table toward the viewer without changing the order of play.
  const sorted=[...table.players].sort((a,b)=>a.seat-b.seat);
  const index=Math.max(0,sorted.findIndex(p=>p.id===viewer.id));
  const [near,...others]=[...sorted.slice(index),...sorted.slice(0,index)];
  const farCount=Math.ceil(sorted.length/2),leftCount=Math.floor((others.length-Math.min(farCount,others.length))/2);
  const far=others.slice(leftCount,leftCount+farCount);
  const bottom=near?[...others.slice(0,leftCount).reverse(),near,...others.slice(leftCount+farCount).reverse()]:[];
  const bot=table.practice&&sorted.find(p=>p.bot);
  const botMove=bot&&latest?.seat===bot.seat?latest:null;
  const thinking=bot&&table.actorSeat===bot.seat&&table.phase!=='complete';
  const dealerLabel=thinking?'Осьминог думает':botMove?'Осьминог · '+describeAction(botMove):'Осьминог';
  const dealtCards=table.board?.length??0;
  const finished=table.phase==='complete';
  const result=(finished?table:!table.handId?table.previousHand:null);
  const showResult=!!result?.payouts?.length;
  return <div className={'pk-surface'+(table.practice?' practice':'')+(table.handId?' in-hand':'')}>
    <SeatRow players={far} table={table} viewer={viewer} bySeat={bySeat} latest={latest}/>
    <div className={'pk-felt'+(showResult?' settled':'')+(showResult&&finished?' just-settled':'')}>
      {showResult?<div className="pk-felt-result" tabIndex={result.payouts.length>1?0:undefined}
        role="region" aria-label="Результат раздачи"><HandResult key={result.handId} result={result} viewerId={viewer.id}
          caption={table.practiceFinished?'Итог тренировки':undefined}/></div>:
        <div className="pk-dealer"><img key={botMove?'move'+botMove.seq:'board'+dealtCards} className={botMove||dealtCards?'pk-dealer-acted':undefined} src={octopus} alt="Осьминог-дилер" decoding="async"/><div><small>{dealerLabel}</small><strong>{phases[table.phase]}</strong></div></div>}
      {!showResult&&<div className="pk-board" aria-label="Общие карты">{Array.from({length:5},(_,i)=><PlayingCard key={table.board?.[i]??i} code={table.board?.[i]}/>)}</div>}
      {!showResult&&<span className="pk-pot"><Coins size={16}/>Банк <b>{format(table.pot)}</b></span>}
    </div>
    <SeatRow players={bottom} table={table} viewer={viewer} bySeat={bySeat} latest={latest}/>
  </div>;
}
function TableActivity({table,viewer,history}){
  const events=table.actions,latestSeq=events?.at(-1)?.seq??0;
  const [shown,setShown]=useState(latestSeq),cursor=useRef(latestSeq);
  useEffect(()=>{
    const unseen=(events||[]).filter(e=>e.seq>cursor.current);
    if(!unseen.length)return;
    function show(seq){cursor.current=seq;setShown(seq);}
    if(unseen.length===1||document.hidden){show(latestSeq);return;}
    // Catch up moves in order while the available buttons and next actor remain live.
    const spacing=Math.min(600,1500/(unseen.length-1));
    show(unseen[0].seq);
    const timers=unseen.slice(1).map((e,i)=>window.setTimeout(()=>show(e.seq),(i+1)*spacing));
    function endReplay(){if(document.hidden){timers.forEach(window.clearTimeout);show(latestSeq);}}
    document.addEventListener('visibilitychange',endReplay);
    return ()=>{timers.forEach(window.clearTimeout);document.removeEventListener('visibilitychange',endReplay);};
  },[events,latestSeq]);
  const visible=(events||[]).filter(e=>e.seq<=shown),latest=visible.at(-1),bySeat=new Map();
  for(const event of visible){
    if(event.street===table.phase||table.phase==='complete'||event===latest||event.action==='fold'||event.action==='allin'||event.allIn)bySeat.set(event.seat,event);
    else bySeat.delete(event.seat);
  }
  return <><TableSurface table={table} viewer={viewer} bySeat={bySeat} latest={latest}/>
    <LatestAction event={latest??table.previousHand?.actions?.at(-1)} previous={!latest} replaying={shown<latestSeq} open={history}/></>;
}
function PlayerList({table,viewer,onClose}){
  return <Dialog title={'Игроки за столом '+table.id} onClose={onClose}><ul className="pk-roster">
    {[...table.players].sort((a,b)=>a.seat-b.seat).map(p=><li key={p.id}><div><strong>{p.name}{p.id===viewer.id?' · вы':''}</strong>
      <small>{[seatState(p),table.actorSeat===p.seat&&table.deadline?'Ходит':null,table.dealerSeat===p.seat?'Баттон':null,p.streetBet?'Ставка '+format(p.streetBet):null].filter(Boolean).join(' · ')||'За столом'}</small></div>
      {p.hole?.length>0&&<span className="pk-pocket">{p.hole.map(c=><PlayingCard key={c} code={c} small/>)}</span>}
      <span>{format(p.stack)}</span></li>)}
    {!table.players.length&&<li>Пока свободны все места.</li>}
  </ul></Dialog>;
}
function TurnActions({table,player,command,busy,expired,error}){
  const {legal}=table,[raiseFor,setRaiseFor]=useState(null),[amount,setAmount]=useState('');
  const turn=[table.handId,table.phase,table.actorSeat,table.bet,table.deadline].join('/');
  const raising=!expired&&!!legal?.canRaise&&raiseFor===turn;
  useEffect(()=>{if(!raising)setRaiseFor(null);},[raising]);
  const raiseTo=/^[0-9]+$/.test(amount)?Number(amount):NaN;
  const valid=!!legal&&Number.isSafeInteger(raiseTo)&&raiseTo>=legal.minRaiseTo&&raiseTo<=legal.maxRaiseTo;
  const callAllIn=legal&&!legal.canCheck&&legal.callAmount===player.stack;
  const act=(action,extra={})=>command({command:'act',handId:table.handId,revision:table.revision,action,...extra});
  return <div className="pk-turn"><div className="pk-actions">
    <button type="button" className="primary" disabled={busy||!legal} onClick={()=>act(legal.canCheck?'check':'call')}>
      {!legal?'Чек / колл':legal.canCheck?'Чек':callAllIn?'Колл олл-ин':'Уравнять'}
      {legal&&<span>{legal.canCheck?'Без ставки':chipCount(legal.callAmount)}</span>}
    </button>
    <button type="button" disabled={busy||!legal} onClick={()=>act('fold')}>Пас</button>
    <button type="button" aria-haspopup="dialog" disabled={busy||!legal?.canRaise} onClick={()=>{setAmount(String(legal.minRaiseTo));setRaiseFor(turn);}}>{table.bet?'Повысить':'Ставка'}</button>
    <button type="button" disabled={busy||!legal?.canAllIn||callAllIn} onClick={()=>act('allin')}>Олл-ин</button>
  </div>
  {legal&&!legal.canRaise&&<p className="pk-bet-limit">{callAllIn?'Для колла нужны все оставшиеся фишки.':legal.maxRaiseTo<legal.minRaiseTo&&legal.canAllIn?'Для полного повышения нужно '+chipCount(legal.minRaiseTo)+'. Повысить можно только олл-ином.':'Повышение закрыто. Можно уравнять ставку или выбрать пас.'}</p>}
  {raising&&<Dialog title={table.bet?'Повысить ставку':'Сделать ставку'} onClose={()=>setRaiseFor(null)}>
    <form className="pk-raise" onSubmit={async e=>{e.preventDefault();if(valid&&!busy){if(await act('raise',{amount:raiseTo}))setRaiseFor(null);}}}>
      <FormError message={error}/>
      <small className="pk-bet-limit" id="raise-range">{legal.minRaiseTo===legal.maxRaiseTo?'Только '+chipCount(legal.maxRaiseTo)+' · все ваши фишки':'От '+format(legal.minRaiseTo)+' до '+chipCount(legal.maxRaiseTo)}</small>
      <label>Ставка до<input aria-describedby="raise-range" type="number" inputMode="numeric" min={legal.minRaiseTo} max={legal.maxRaiseTo} step={1} value={amount} placeholder={String(legal.minRaiseTo)} onChange={e=>setAmount(e.target.value)}/></label>
      <button type="submit" disabled={busy||!valid}>{valid?'Внести '+format(raiseTo-player.streetBet):'Внести ставку'}</button>
      <input type="range" disabled={legal.minRaiseTo===legal.maxRaiseTo} aria-label="Размер ставки" min={legal.minRaiseTo} max={legal.maxRaiseTo} step={1} value={valid?raiseTo:legal.minRaiseTo} onChange={e=>setAmount(e.target.value)}/>
    </form>
  </Dialog>}</div>;
}
function TableChat({table,viewer,command,busy,error,onChatSound}){
  const [open,setOpen]=useState(false),[draft,setDraft]=useState('');
  const list=useRef(null),follow=useRef(true),seen=useRef(null);
  React.useLayoutEffect(()=>{
    if(open&&list.current&&follow.current)list.current.scrollTop=list.current.scrollHeight;
  },[open,table.chatVersion]);
  useEffect(()=>{
    const previous=seen.current,current=new Set(table.chat.map(m=>m.author+'/'+m.id));
    if(previous){
      const incoming=table.chat.filter(m=>!previous.has(m.author+'/'+m.id)&&m.author!==viewer.id);
      // One chime per poll is enough, even when several messages arrive together.
      if(incoming.length)onChatSound?.(Math.max(...incoming.map(m=>m.at)),'poker-table-'+table.id);
    }
    seen.current=current;
  },[table.chat,table.chatVersion,table.id,viewer.id,onChatSound]);
  async function send(event){
    event.preventDefault();
    if(!draft.trim()||busy)return;
    const sent=draft,form=event.currentTarget;
    if(await command({command:'chat',text:sent.trim()})){
      if(form?.querySelector('textarea')?.value===sent)form.dispatchEvent(new Event('desk-composer-sent',{bubbles:true}));
      setDraft(current=>current===sent?'':current);
      follow.current=true;
    }
  }
  function composeKey(event){
    if(event.key!=='Enter'||event.shiftKey||event.nativeEvent.isComposing)return;
    event.preventDefault();
    if(!busy&&draft.trim())event.currentTarget.form?.requestSubmit();
  }
  return <><button type="button" className="button secondary pk-chat-open" data-web-update-sensitive={Boolean(draft)||undefined} onClick={()=>{follow.current=true;setOpen(true);}}><MessagesSquare size={17}/>Чат стола</button>
    {open&&<Dialog title={'Чат стола '+table.id} onClose={()=>setOpen(false)}>
      <ol className="pk-chat-log" role="log" aria-label="Сообщения за столом" aria-live="polite" ref={list}
        onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<48;}}>
        {table.chat.map(m=><li key={m.author+'/'+m.id} className={m.author===viewer.id?'mine':''}>
          <div className="pk-chat-meta"><strong>{m.author===viewer.id?'Вы':m.name}</strong><time dateTime={new Date(m.at).toISOString()}>{new Date(m.at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}</time></div>
          <p>{m.text}</p></li>)}
      </ol>
      {!table.chat.length&&<p className="muted">За столом пока нет сообщений.</p>}
      <FormError message={error}/>
      <form className="pk-chat-compose" onSubmit={send}><label>Сообщение<textarea rows={2} maxLength={400} value={draft} aria-describedby="pk-chat-compose-hint" onChange={e=>setDraft(e.target.value)} onKeyDown={composeKey}/></label>
        <button type="submit" className="icon-button" disabled={busy||!draft.trim()} aria-label="Отправить в чат стола"><Send size={18}/></button></form>
      <small className="pk-chat-hint" id="pk-chat-compose-hint">Enter — отправить · Shift+Enter — новая строка</small>
    </Dialog>}</>;
}
function PokerTable({state,viewer,command,busy,error,offset,back,showRules,onChatSound,refresh,checking}){
  const {table}=state,[dialog,setDialog]=useState(''),[practiceEnded,setPracticeEnded]=useState(false);
  const [historyHand,setHistoryHand]=useState(null);
  // Only expiration, not every clock tick, invalidates the other turn hints.
  const [expiredDeadline,setExpiredDeadline]=useState(null);
  const inactive=checking||table.deadline>0&&(expiredDeadline===table.deadline||table.deadline<=Date.now()+offset);
  const display=inactive?{...table,actorSeat:null,legal:null,deadline:0}:table;
  function history(handId){setHistoryHand(handId);setDialog('history');}
  const practice=!!table.practice,wasPracticing=useRef(practice);
  useEffect(()=>{
    if(practice)setPracticeEnded(false);
    else if(wasPracticing.current)setPracticeEnded(true);
    wasPracticing.current=practice;
  },[practice]);
  const me=table.players.find(p=>p.id===viewer.id),actor=table.players.find(p=>p.seat===table.actorSeat);
  const winningCards=table.phase==='complete'?table.winningHands?.find(h=>h.seat===me?.seat)?.cards:undefined;
  const mine=!!me,atOther=state.myTable!=null&&state.myTable!==table.id;
  let status=phases[table.phase];
  if(me?.leaving)status='Вы уходите после раздачи';
  else if(me?.waiting&&table.phase!=='waiting')status='Вы в следующей раздаче';
  else if(table.phase==='waiting')status=mine?'Ждём ещё одного игрока':'За столом есть свободные места';
  else if(table.legal)status='Ваш ход';
  else if(actor&&table.deadline)status='Ходит '+actor.name;
  const prior=table.handId&&table.previousHand?.payouts?.length?table.previousHand:null;
  return <div className={'pk-table'+(practice?' pk-practice':'')} data-web-update-sensitive={mine||undefined}>
    <div className="pk-game-grid"><section className="pk-room" aria-label={'Стол '+table.id}>
      <header className="pk-table-tools">
        <button className="pk-back" type="button" aria-label="Все столы" onClick={back}><ArrowLeft size={19}/><span>Все столы</span></button>
        <div className="pk-room-title"><h2>{practice?'Тренировка':'Стол '+table.id}</h2><small>Блайнды {table.blinds.map(format).join(' / ')}</small></div>
        <div className="pk-room-menu"><button type="button" onClick={()=>setDialog('players')} aria-label="Игроки за столом"><Users size={16}/>{table.players.length}/{practice?2:10}</button><IconButton icon={Info} label="Правила покера" onClick={showRules}/></div>
      </header>
      <TableActivity key={table.handId??'waiting'} table={display} viewer={viewer} history={()=>history(null)}/>
    </section>
    <section className="pk-player-panel" aria-label="Ваше место">
      {mine?<><div className="pk-hand"><div><small>Ваши карты</small><span className="pk-pocket">
        {[0,1].map(i=><PlayingCard key={i} code={me.hole?.[i]} highlight={winningCards?.includes(me.hole?.[i])}/>)}</span></div>
        <div className="pk-stack"><small>{practice?'Учебные фишки':'Фишки за столом'}</small><strong><Coins size={19}/>{format(me.stack)}</strong></div></div></>:
        <div className="pk-stack"><small>Ваши фишки</small><strong><Coins size={19}/>{format(state.wallet)}</strong></div>}
      {practiceEnded&&<p className="pk-session-note" role="status">Тренировка завершена. {mine?'Ваше место за общим столом сохранено.':'Вы смотрите общий стол.'}</p>}
      {Array.isArray(table.chat)&&<TableChat key={viewer.id+'/'+table.id} table={table} viewer={viewer} command={command} busy={busy} error={error} onChatSound={onChatSound}/>}
      <TurnPanel onExpired={setExpiredDeadline} error={error} checking={checking} refresh={refresh} table={table} offset={offset} status={status} actor={actor} player={me} canAct={!!table.legal&&mine&&!me.leaving} command={command} busy={busy}/>
      {table.phase==='complete'&&table.showdown?.length>0&&<details className="pk-showdown"><summary>Карты на вскрытии</summary>
        <div className="pk-showdown-board"><small>Общие карты</small><div className="pk-board">{table.board.map(c=>
          <PlayingCard key={c} code={c} small highlight={table.winningHands?.some(h=>h.cards.includes(c))}/>)}</div></div>
        <ul className="pk-roster">{table.showdown.map(p=><li key={p.id}><div><strong>{p.name}</strong><small>{p.rank}</small></div><span className="pk-pocket">{p.hole.map(c=><PlayingCard key={c} code={c} small highlight={table.winningHands?.some(h=>h.seat===p.seat&&h.cards.includes(c))}/>)}</span></li>)}</ul>
      </details>}
      {!mine&&!practice&&<button type="button" className="button primary pk-join" disabled={busy||atOther||!state.wallet||table.players.length>=10} onClick={()=>command({command:'join'})}>
        {atOther?'Вы за другим столом':table.players.length>=10?'Все места заняты':!state.wallet?'Фишки закончились':'Сесть за '+format(buyIn(state.wallet))}</button>}
      {table.practiceAvailable&&!practice&&<button type="button" className="pk-start-practice" disabled={busy} onClick={()=>command({command:'practice'})}>
        <span><strong>Сыграть с осьминогом</strong><small>На учебные фишки</small></span><ChevronRight size={17}/>
      </button>}
      {mine&&!me.leaving&&!practice&&<button type="button" className="button secondary pk-invite" disabled={busy} onClick={()=>command({command:'invite'})}><UserPlus size={16}/>Пригласить</button>}
      {practice?<><p className="pk-session-note">Если за стол сядет коллега, тренировка завершится.</p><button type="button" className="pk-exit" disabled={busy} onClick={()=>command({command:'stopPractice'})}><LogOut size={15}/>Завершить тренировку</button></>:
        mine&&!me.leaving&&<button type="button" className="pk-exit" disabled={busy} onClick={()=>setDialog('leave')}><LogOut size={15}/>Встать из-за стола</button>}
    </section></div>
    {prior&&<LastHand hand={prior} open={()=>history(prior.handId)}/>}
    {dialog==='players'&&<PlayerList table={display} viewer={viewer} onClose={()=>setDialog('')}/>}
    {dialog==='history'&&<ActionHistory table={display} viewerId={viewer.id} onClose={()=>setDialog('')} initialHand={historyHand}/>}
    {dialog==='leave'&&<Dialog title="Встать из-за стола?" onClose={()=>setDialog('')}><p className="pk-leave-note">Свободные фишки вернутся в запас. Если раздача уже идёт, расчёт завершится после неё.</p><div className="button-row">
      <button type="button" className="button secondary" onClick={()=>setDialog('')}>Остаться</button>
      <button type="button" className="button primary" disabled={busy} onClick={()=>{setDialog('');command({command:'leave'});}}>Встать</button></div></Dialog>}
  </div>;
}
function GameSession({tableId,viewer,open,onChatSound}){
  const game=usePoker(tableId),[rules,setRules]=useState(false);
  return <div className="poker-game">
    {game.networkError&&<div className="pk-connection" role="status"><span>{game.networkError}</span><button type="button" onClick={game.refresh}>Повторить</button></div>}
    {game.networkError&&!game.state&&tableId&&<button type="button" className="pk-exit" onClick={()=>open(null)}><ArrowLeft size={16}/>Все столы</button>}
    {!game.state?.paused&&<FormError message={game.actionError}/>}
    {!game.state&&!game.networkError&&<p className="pk-loading" role="status">Открываем {tableId?'стол':'игровую комнату'}…</p>}
    {game.state?.paused&&<section className="pk-loading pk-recess" role="status"><h2>{game.state.message}</h2><p>Покер откроется в 00:00 по Москве.</p></section>}
    {game.state&&!game.state.paused&&(tableId?<PokerTable refresh={game.refresh} checking={game.checking} error={game.actionError} state={game.state} viewer={viewer} command={game.command} busy={game.busy} offset={game.offset} back={()=>open(null)} showRules={()=>setRules(true)} onChatSound={onChatSound}/>:
      <PokerLobby state={game.state} open={open} showRules={()=>setRules(true)} command={game.command} busy={game.busy}/>)}
    {rules&&!game.state?.paused&&<GameRules onClose={()=>setRules(false)}/>}
  </div>;
}
export default function Poker({viewer,onChatSound}){
  const [tableId,open]=useState(()=>parseRoute().table??null);
  return <GameSession key={tableId||'lobby'} tableId={tableId} viewer={viewer} open={open} onChatSound={onChatSound}/>;
}
