// Cards and unfinished hands are private server state. Clients receive filtered table views.
export const SMALL_BLIND = 10;
export const BIG_BLIND = 20;
export const TURN_MS = 17_000;
const previousTurnMs = 10_000;
const actionLimit = 48;
const ranks = '23456789TJQKA';
const suits = 'cdhs';
const labels = ['Старшая карта', 'Пара', 'Две пары', 'Тройка', 'Стрит', 'Флеш', 'Фулл-хаус', 'Каре', 'Стрит-флеш'];

function shuffledDeck() {
  const deck = [...suits].flatMap(suit => [...ranks].map(rank => rank + suit));
  const random = new Uint8Array(96);
  let cursor = random.length;
  for (let i = deck.length - 1; i > 0; i--) {
    let value;
    do {
      if (cursor === random.length) {
        crypto.getRandomValues(random);
        cursor = 0;
      }
      value = random[cursor++];
    } while (value >= 256 - 256 % (i + 1));
    const j = value % (i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function straightHigh(values) {
  const cards = new Set(values);
  if (cards.has(14)) cards.add(1);
  for (let high = 14; high >= 5; high--) {
    if ([0, 1, 2, 3, 4].every(offset => cards.has(high - offset))) return high;
  }
  return 0;
}

const rankCounts = {1:[2,1,1,1], 2:[2,2,1], 3:[3,1,1], 6:[3,2], 7:[4,1]};

function selectFive(cards, category, kickers) {
  let pool = [...cards];
  if (category === 5 || category === 8) {
    const flush = [...suits].find(s => pool.filter(card => card[1] === s).length >= 5);
    pool = pool.filter(card => card[1] === flush);
  }
  const straight = category === 4 || category === 8;
  const wanted = straight
    ? Array.from({length:5}, (_,i) => kickers[0]-i === 1 ? 14 : kickers[0]-i)
    : kickers.flatMap((rank,i) => Array(rankCounts[category]?.[i] ?? 1).fill(rank));
  // Board cards come first at showdown, so an equally good card on the board
  // is used before a pocket card of the same rank. Suits never break a tie.
  return wanted.map(rank => pool.splice(pool.findIndex(card => ranks.indexOf(card[0])+2 === rank),1)[0]);
}

function strength(category, kickers, cards) {
  let value = category;
  for (let i = 0; i < 5; i++) value = value * 15 + (kickers[i] || 0);
  const label = category === 8 && kickers[0] === 14 ? 'Роял-флеш' : labels[category];
  return cards ? {value, label, cards:selectFive(cards,category,kickers)} : {value,label};
}

export function evaluateSeven(cards, includeFive = false) {
  if (cards.length !== 7 || new Set(cards).size !== 7) throw Error('Некорректная комбинация карт.');
  const score = (category,kickers) => strength(category,kickers,includeFive ? cards : null);
  const counts = new Map(), suited = new Map();
  for (const card of cards) {
    const rank = ranks.indexOf(card[0]) + 2;
    if (rank < 2 || card.length !== 2 || !suits.includes(card[1])) throw Error('Некорректная карта.');
    counts.set(rank, (counts.get(rank) || 0) + 1);
    if (!suited.has(card[1])) suited.set(card[1], []);
    suited.get(card[1]).push(rank);
  }
  const desc = (a, b) => b - a;
  const values = [...counts.keys()].sort(desc);
  const flushCards = [...suited.values()].find(group => group.length >= 5);
  const straightFlush = flushCards && straightHigh(flushCards);
  if (straightFlush) return score(8, [straightFlush]);
  const quad = values.find(rank => counts.get(rank) === 4);
  if (quad) return score(7, [quad, values.find(rank => rank !== quad)]);
  const trips = values.find(rank => counts.get(rank) >= 3);
  const pairs = values.filter(rank => counts.get(rank) >= 2);
  const fullPair = pairs.find(rank => rank !== trips);
  if (trips && fullPair) return score(6, [trips, fullPair]);
  if (flushCards) return score(5, flushCards.sort(desc).slice(0, 5));
  const straight = straightHigh(values);
  if (straight) return score(4, [straight]);
  if (trips) return score(3, [trips, ...values.filter(rank => rank !== trips).slice(0, 2)]);
  if (pairs.length >= 2) return score(2, [pairs[0], pairs[1], values.find(rank => !pairs.slice(0, 2).includes(rank))]);
  if (pairs.length) return score(1, [pairs[0], ...values.filter(rank => rank !== pairs[0]).slice(0, 3)]);
  return score(0, values.slice(0, 5));
}

// Seat order is fixed for the entire hand, including players who leave the table.
function clockwise(players, afterSeat) {
  return [...players.filter(p => p.seat > afterSeat), ...players.filter(p => p.seat <= afterSeat)];
}

function pay(hand, player, chips) {
  player.stack -= chips;
  player.streetBet += chips;
  player.contribution += chips;
  hand.pot += chips;
}

// Existing hands have an absolute deadline, so extend the current turn from
// its original start. Past actions cannot be reconstructed from the pot.
export function upgradeHand(hand) {
  if (!hand || hand.turnMs === TURN_MS) return false;
  if (hand.street !== 'complete' && Number.isFinite(hand.deadline)) {
    hand.deadline += TURN_MS - (hand.turnMs ?? previousTurnMs);
  }
  hand.turnMs = TURN_MS;
  hand.actions ??= [];
  return true;
}

function recordAction(hand, player, action, amount, reason, at, wager = null) {
  const actions = hand.actions;
  // Capture this before advancing the street, refunding an uncalled bet,
  // or paying the pot. The player's next displayed stack may already differ.
  const allIn = amount > 0 && player.stack === 0;
  actions.push({seq:(actions.at(-1)?.seq ?? 0) + 1, street:hand.street, seat:player.seat,
    action:allIn && wager ? 'allin' : action, amount, total:player.streetBet, allIn, wager, reason, at});
  if (actions.length > actionLimit) actions.shift();
}

// The previous hand keeps public bets and winning five-card hands. Seat identities
// remain server-side so account removal can anonymize retained display names.
export function archiveHand(hand, handId) {
  return {handId, outcome:hand.outcome, actions:hand.actions ?? [], winningHands:winningHands(hand),
    players:hand.players.map(({id,seat,name})=>({id,seat,name})),
    payouts:hand.payouts.map(({id,amount})=>({seat:hand.players.find(p=>p.id===id).seat,amount,rank:hand.ranks?.[id]}))};
}

function refundUncalled(hand) {
  const [highest, runnerUp] = [...hand.players].sort((a, b) => b.streetBet - a.streetBet);
  const excess = highest.streetBet - runnerUp.streetBet;
  if (excess > 0) pay(hand, highest, -excess);
}

function dealStreet(hand) {
  hand.deck.pop(); // Burn one card before the flop, turn and river.
  const count = hand.board.length === 0 ? 3 : 1;
  for (let i = 0; i < count; i++) hand.board.push(hand.deck.pop());
  hand.street = {3:'flop', 4:'turn', 5:'river'}[hand.board.length];
}

function showdownResult(hand, live) {
  const scores = new Map(live.map(p => {
    const score = evaluateSeven([...hand.board,...p.hole],true);
    if (score.label==='Тройка' && p.hole.every(card => card[0]===score.cards[0][0])) score.label='Сет';
    return [p.id,score];
  }));
  const levels = [...new Set(hand.players.map(p => p.contribution).filter(Boolean))].sort((a,b) => a-b);
  const prizes = new Map();
  let previous = 0, previousEligible, mainWinners, pot = -1, outcome = 'showdown';
  for (const level of levels) {
    const amount = (level-previous)*hand.players.filter(p => p.contribution>=level).length;
    let eligible = live.filter(p => p.contribution>=level);
    // If every contributor to a side pot left, the deepest live hands contest its dead chips.
    if (!eligible.length) {
      const top = Math.max(...live.map(p => p.contribution));
      eligible = live.filter(p => p.contribution===top);
    }
    const seats = eligible.map(p => p.seat).join(',');
    // A folded player's shorter contribution doesn't create a new contest.
    if (previousEligible!==seats) pot++;
    previousEligible = seats;
    const best = Math.max(...eligible.map(p => scores.get(p.id).value));
    const winners = clockwise(eligible.filter(p => scores.get(p.id).value===best),hand.dealerSeat);
    if (!mainWinners) {
      mainWinners = winners;
      if (winners.length>1) outcome = 'split';
    } else if (mainWinners.length!==winners.length || winners.some((p,i) => p!==mainWinners[i])) {
      outcome = 'sidePots';
    }
    const equalShare = Math.floor(amount/winners.length), extra = amount%winners.length;
    winners.forEach((p,index) => {
      const share = equalShare+Number(index<extra);
      if (!prizes.has(p.id)) prizes.set(p.id,{seat:p.seat,amount:0,pots:[]});
      const prize = prizes.get(p.id);
      prize.amount += share;
      if (prize.pots.at(-1)?.index===pot) prize.pots.at(-1).amount += share;
      else prize.pots.push({index:pot,amount:share});
    });
    previous = level;
  }
  return {
    outcome,
    payouts:[...prizes].map(([id,prize]) => ({id,amount:prize.amount})),
    ranks:Object.fromEntries([...scores].map(([id,score]) => [id,score.label])),
    winningHands:[...prizes].map(([id,{seat,pots}]) => ({seat,pots,rank:scores.get(id).label,cards:scores.get(id).cards}))
  };
}

export function winningHands(hand) {
  if (hand?.street!=='complete' || !hand.showdown) return [];
  if (hand.winningHands) return hand.winningHands;
  // A previous release may still have a complete live hand. An older compact
  // archive lacks the board, pockets and contributions needed to replay settlement.
  const live = hand.players.filter(p => !p.folded);
  if (hand.board?.length!==5 || live.length<2 || live.some(p => p.hole?.length!==2)) return [];
  const result = showdownResult(hand,live);
  const paid = new Map(hand.payouts.map(p => [p.id,p.amount]));
  if (paid.size!==result.payouts.length || result.payouts.some(p => paid.get(p.id)!==p.amount)) return [];
  return result.winningHands;
}

function finish(hand, live, now) {
  hand.showdown = live.length>1;
  if (hand.showdown) {
    while (hand.board.length<5) dealStreet(hand);
    Object.assign(hand,showdownResult(hand,live));
  } else {
    hand.outcome = 'uncontested';
    hand.payouts = [{id:live[0].id,amount:hand.pot}];
  }
  const shares = new Map(hand.payouts.map(p => [p.id,p.amount]));
  for (const p of hand.players) p.stack += shares.get(p.id) || 0;
  hand.actorSeat = null;
  hand.deadline = null;
  hand.street = 'complete';
  hand.finishedAt = now;
}

function advance(hand, afterSeat, now, preserveTurn = false) {
  const live = hand.players.filter(p => !p.folded);
  const funded = live.filter(p => p.stack > 0);
  if (funded.length === 1 && live.length > 1) {
    // No betting into a dry side pot. A lone funded player can only match the actual highest live wager.
    hand.bet = Math.max(...live.filter(p => p !== funded[0]).map(p => p.streetBet));
  }
  const pending = funded.filter(p => p.streetBet < hand.bet || (funded.length > 1 && p.actedAt === null));
  if (live.length > 1 && pending.length) {
    if (preserveTurn && pending.some(p => p.seat === hand.actorSeat)) return;
    hand.actorSeat = clockwise(pending, afterSeat)[0].seat;
    hand.deadline = now + TURN_MS;
    return;
  }
  refundUncalled(hand);
  if (live.length === 1 || funded.length <= 1 || hand.board.length === 5) {
    finish(hand, live, now);
    return;
  }
  dealStreet(hand);
  hand.bet = 0;
  hand.minRaise = hand.blinds.big;
  for (const p of hand.players) {
    p.streetBet = 0;
    p.actedAt = null;
  }
  hand.actorSeat = clockwise(funded, hand.dealerSeat)[0].seat;
  hand.deadline = now + TURN_MS;
}

export function createHand(players, dealerSeat, now = Date.now(), bigBlind = BIG_BLIND) {
  if (!Number.isSafeInteger(bigBlind) || bigBlind < 2 || bigBlind % 2) throw Error('Неверный размер блайндов.');
  if (!Array.isArray(players) || players.length < 2 || players.length > 10 ||
      !players.some(p => p.seat === dealerSeat) || new Set(players.map(p => p.seat)).size !== players.length ||
      new Set(players.map(p => p.id)).size !== players.length ||
      players.some(p => typeof p.id !== 'string' || !p.id || !Number.isInteger(p.seat) || p.seat < 0 || p.seat >= 10 ||
        !Number.isSafeInteger(p.stack) || p.stack <= 0) || !Number.isSafeInteger(players.reduce((n,p) => n+p.stack,0))) {
    throw Error('Неверный состав стола.');
  }
  const seats = players.map(({id, seat, stack}) => ({id, seat, stack, folded:false, hole:[], streetBet:0, contribution:0, actedAt:null})).sort((a,b) => a.seat - b.seat);
  const deck = shuffledDeck(), order = clockwise(seats, dealerSeat);
  for (let pass = 0; pass < 2; pass++) for (const p of order) p.hole.push(deck.pop());
  const small = seats.length === 2 ? seats.find(p => p.seat === dealerSeat) : order[0];
  const big = clockwise(seats, small.seat)[0];
  const smallBlind = bigBlind / 2;
  const hand = {street:'preflop', players:seats, deck, board:[], dealerSeat,
    blinds:{smallSeat:small.seat, bigSeat:big.seat, small:smallBlind, big:bigBlind}, actorSeat:null, deadline:null,
    bet:bigBlind, minRaise:bigBlind, pot:0, showdown:false, payouts:[], turnMs:TURN_MS, actions:[]};
  pay(hand, small, Math.min(small.stack, smallBlind));
  recordAction(hand, small, 'smallBlind', small.streetBet, 'blind', now);
  pay(hand, big, Math.min(big.stack, bigBlind));
  recordAction(hand, big, 'bigBlind', big.streetBet, 'blind', now);
  advance(hand, big.seat, now);
  return hand;
}

export function legalActions(hand, id) {
  const p = hand.players.find(p => p.id === id);
  if (!p || hand.street === 'complete' || p.seat !== hand.actorSeat || p.folded || p.stack <= 0) return null;
  const callAmount = Math.min(p.stack, Math.max(0, hand.bet - p.streetBet));
  const minRaiseTo = hand.bet + hand.minRaise, maxRaiseTo = p.streetBet + p.stack;
  const reopened = p.actedAt === null || hand.bet - p.actedAt >= hand.minRaise;
  const mayRaise = reopened && hand.players.some(other => other !== p && !other.folded && other.stack > 0);
  return {callAmount, canCheck:callAmount === 0, minRaiseTo, maxRaiseTo,
    canRaise:mayRaise && maxRaiseTo >= minRaiseTo, canAllIn:maxRaiseTo <= hand.bet || mayRaise};
}

export function act(hand, id, action, amount, now = Date.now()) {
  const legal = legalActions(hand, id);
  if (!legal) throw Error('Сейчас ход другого игрока.');
  if (now >= hand.deadline) throw Error('Время хода закончилось.');
  const p = hand.players.find(p => p.id === id);
  const stackBefore = p.stack, betBefore = hand.bet;
  switch (action) {
    case 'fold':
      p.folded = true;
      break;
    case 'check':
      if (!legal.canCheck) throw Error('Сначала нужно уравнять ставку.');
      p.actedAt = p.streetBet;
      break;
    case 'call':
      if (legal.canCheck) throw Error('Уравнивать нечего. Можно пропустить ход.');
      pay(hand, p, legal.callAmount);
      p.actedAt = p.streetBet;
      break;
    case 'allin':
    case 'raise': {
      const to = action === 'allin' ? legal.maxRaiseTo : amount;
      const shortAllIn = to === legal.maxRaiseTo && legal.canAllIn;
      if (!Number.isSafeInteger(to) || to > legal.maxRaiseTo || to <= p.streetBet ||
          (action === 'raise' && to <= hand.bet) || (action === 'allin' && !legal.canAllIn) ||
          (!shortAllIn && (!legal.canRaise || to < legal.minRaiseTo))) throw Error('Недопустимый размер ставки.');
      const increase = to - hand.bet;
      pay(hand, p, to - p.streetBet);
      p.actedAt = p.streetBet;
      if (increase >= hand.minRaise) hand.minRaise = increase;
      hand.bet = Math.max(hand.bet, to);
      break;
    }
    default:
      throw Error('Неизвестный ход.');
  }
  const paid = stackBefore - p.stack;
  let wager = null;
  if (paid > 0) wager = betBefore === 0 ? 'bet' : p.streetBet > betBefore ? 'raise' : 'call';
  recordAction(hand, p, wager ?? action, paid, 'turn', now, wager);
  advance(hand, p.seat, now);
  return hand;
}

export function timeout(hand, now = Date.now()) {
  if (hand.street === 'complete' || now < hand.deadline) return false;
  const p = hand.players.find(p => p.seat === hand.actorSeat);
  const check = legalActions(hand, p.id).canCheck;
  if (check) p.actedAt = p.streetBet;
  else p.folded = true;
  recordAction(hand, p, check ? 'check' : 'fold', 0, 'timeout', hand.deadline);
  advance(hand, p.seat, now);
  return true;
}

export function leaveHand(hand, id, now = Date.now(), reason = 'leave') {
  const p = hand.players.find(p => p.id === id);
  // A disconnected all-in player retains the right to contest the pot.
  if (hand.street === 'complete' || !p || p.folded || p.stack === 0) return false;
  p.folded = true;
  recordAction(hand, p, 'fold', 0, reason, now);
  advance(hand, hand.actorSeat, now, p.seat !== hand.actorSeat);
  return true;
}
