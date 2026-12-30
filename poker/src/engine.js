// TZBETZ Hold'em engine: No-Limit Texas Hold'em rules, run only on the server.
// Pure logic: the table state is a plain object (saved by the Durable Object), time and randomness are passed in.

export const SEATS = 8;
const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const RANK_NAME = { 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight', 9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace' };
const PLURAL = (v) => (v === 6 ? 'Sixes' : RANK_NAME[v] + 's');
const BUST_MS = 3 * 60000; // out of chips and no add-on for 3 minutes = stood up
const PAUSE = { street: 900, runout: 1300, showdown: 5500, uncontested: 4000, between: 3000, firstStart: 5000 };

// ---------- cards ----------
export function newDeck(rand) {
  const d = [];
  for (const r of RANKS) for (const s of SUITS) d.push(r + s);
  for (let i = d.length - 1; i > 0; i--) { const j = rand(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}
const val = (c) => RANKS.indexOf(c[0]) + 2;

// Score 5 cards: higher number = better hand.
function score5(cards) {
  const v = cards.map(val).sort((a, b) => b - a);
  const flush = cards.every((c) => c[1] === cards[0][1]);
  const uniq = [...new Set(v)];
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (v[0] - v[4] === 4) straightHigh = v[0];
    else if (v[0] === 14 && v[1] === 5) straightHigh = 5; // A-2-3-4-5
  }
  const counts = {};
  v.forEach((x) => { counts[x] = (counts[x] || 0) + 1; });
  const groups = Object.entries(counts).map(([k, n]) => [Number(k), n]).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  let cat, tb;
  if (straightHigh && flush) { cat = 8; tb = [straightHigh]; }
  else if (groups[0][1] === 4) { cat = 7; tb = [groups[0][0], groups[1][0]]; }
  else if (groups[0][1] === 3 && groups[1][1] === 2) { cat = 6; tb = [groups[0][0], groups[1][0]]; }
  else if (flush) { cat = 5; tb = v; }
  else if (straightHigh) { cat = 4; tb = [straightHigh]; }
  else if (groups[0][1] === 3) { cat = 3; tb = groups.map((g) => g[0]); }
  else if (groups[0][1] === 2 && groups[1][1] === 2) { cat = 2; tb = groups.map((g) => g[0]); }
  else if (groups[0][1] === 2) { cat = 1; tb = groups.map((g) => g[0]); }
  else { cat = 0; tb = v; }
  let s = cat;
  for (let i = 0; i < 5; i++) s = s * 15 + (tb[i] || 0);
  return { score: s, cat, tb };
}

function handName(cat, tb) {
  switch (cat) {
    case 8: return tb[0] === 14 ? 'Royal flush' : `Straight flush, ${RANK_NAME[tb[0]]} high`;
    case 7: return `Four of a kind, ${PLURAL(tb[0])}`;
    case 6: return `Full house, ${PLURAL(tb[0])} full of ${PLURAL(tb[1])}`;
    case 5: return `Flush, ${RANK_NAME[tb[0]]} high`;
    case 4: return `Straight, ${RANK_NAME[tb[0]]} high`;
    case 3: return `Three of a kind, ${PLURAL(tb[0])}`;
    case 2: return `Two pair, ${PLURAL(tb[0])} and ${PLURAL(tb[1])}`;
    case 1: return `Pair of ${PLURAL(tb[0])}`;
    default: return `${RANK_NAME[tb[0]]} high`;
  }
}

// Best 5 of up to 7 cards.
export function bestHand(cards) {
  let best = null, bestCards = null;
  const n = cards.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
    const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
    const s = score5(five);
    if (!best || s.score > best.score) { best = s; bestCards = five; }
  }
  return { score: best.score, name: handName(best.cat, best.tb), cards: bestCards };
}

// ---------- table ----------
export function freshState() {
  return {
    cfg: { open: false, mode: 'free', sb: 5, bb: 10, minBuy: 100, maxBuy: 1000, actionSec: 20, paused: false, closing: false, freeChips: 1000, approval: 'busted' },
    reqs: [], ok: {}, out: {}, banned: {}, // seat requests, approved players, players who busted, blocked players
    pendingBlinds: null,
    seats: Array(SEATS).fill(null),
    button: -1,
    hand: null,
    handNo: 0,
    nextHandAt: 0,
    last: null,        // results of the last hand
    log: [],
    cashouts: [],      // {uid, name, amount} for the server to pay back (points mode)
  };
}

// ---------- host approval of seats ----------
const REQ_MS = 10 * 60000;   // a request nobody answers disappears after 10 minutes
const OK_MS = 15 * 60000;    // an approval for a busted player must be used within 15 minutes
export function ensure(st) {
  if (!st.cfg.approval) st.cfg.approval = 'busted';
  if (!st.reqs) st.reqs = [];
  if (!st.ok) st.ok = {};
  if (!st.out) st.out = {};
  if (!st.banned) st.banned = {};
}
// null = free to sit or add chips, 'approve' = needs the host to say yes first, 'banned' = the host blocked this player
export function gate(st, uid, isHost) {
  ensure(st);
  if (isHost) return null;
  if (st.banned[uid]) return 'banned';
  if (st.cfg.approval === 'off') return null;
  if (st.ok[uid]) return null;
  if (st.cfg.approval === 'all' || st.out[uid]) return 'approve';
  return null;
}
export function request(st, user, kind, seat, amount, now) {
  ensure(st);
  st.reqs = st.reqs.filter((r) => r.uid !== user.uid);
  st.reqs.push({ uid: user.uid, name: user.name, avatar: user.avatar || null, kind, seat, amount, bust: Boolean(st.out[user.uid]), at: now });
  if (st.reqs.length > 20) st.reqs.shift();
}
export function approve(st, uid, now) {
  ensure(st);
  const r = st.reqs.find((x) => x.uid === uid);
  if (!r) return 'That request is gone';
  st.reqs = st.reqs.filter((x) => x.uid !== uid);
  st.ok[uid] = { at: now, bust: Boolean(st.out[uid]) };
  return null;
}
export function deny(st, uid) { ensure(st); st.reqs = st.reqs.filter((x) => x.uid !== uid); return null; }
export function block(st, uid, name, now) {
  ensure(st);
  st.banned[uid] = String(name || 'Player').slice(0, 24);
  st.reqs = st.reqs.filter((x) => x.uid !== uid);
  delete st.ok[uid];
  if (seatOf(st, uid) !== -1) stand(st, uid, now);
  return null;
}
export function unblock(st, uid) { ensure(st); delete st.banned[uid]; return null; }
export function setApproval(st, mode) {
  ensure(st);
  if (!['busted', 'all', 'off'].includes(mode)) return 'Pick busted, everyone or off';
  st.cfg.approval = mode;
  if (mode === 'off') st.reqs = [];
  return null;
}
// a player sat down or added chips after getting the OK: use it up
export function consume(st, uid) {
  ensure(st);
  const o = st.ok[uid];
  delete st.out[uid];
  if (o && o.bust) { if (st.cfg.approval === 'all') st.ok[uid] = { at: o.at, bust: false }; else delete st.ok[uid]; }
}

const say = (st, text) => { st.log.push(text); if (st.log.length > 40) st.log.splice(0, st.log.length - 40); };
const nextSeat = (from, ok) => { for (let i = 1; i <= SEATS; i++) { const s = (from + i + SEATS) % SEATS; if (ok(s)) return s; } return -1; };
const inHand = (st, s) => Boolean(st.hand && st.hand.p[s]);
const live = (st, s) => inHand(st, s) && !st.hand.p[s].folded;
const canAct = (st, s) => live(st, s) && !st.hand.p[s].allin;
const dealable = (st, s) => { const x = st.seats[s]; return Boolean(x && !x.sitOut && !x.leaving && x.stack > 0); };
export const seatOf = (st, uid) => st.seats.findIndex((x) => x && x.uid === uid);

export function readyCount(st) { let n = 0; for (let s = 0; s < SEATS; s++) if (dealable(st, s)) n++; return n; }

// ---------- seating ----------
export function sit(st, seat, player, stack, now) {
  if (!st.cfg.open || st.cfg.closing) return 'The table is closed';
  if (seat < 0 || seat >= SEATS || st.seats[seat]) return 'That seat is taken';
  if (seatOf(st, player.uid) !== -1) return 'You already have a seat';
  st.seats[seat] = { uid: player.uid, name: player.name, avatar: player.avatar || null, stack, sitOut: false, leaving: false, timeouts: 0, sitOutSince: 0, bought: stack, month: player.month || 0, bot: Boolean(player.bot) };
  say(st, `${player.name} sits down with ${stack.toLocaleString('en-US')}`);
  schedule(st, now);
  return null;
}

function cashOut(st, s) {
  const x = st.seats[s];
  if (!x) return;
  if (x.stack > 0 || st.cfg.mode === 'points') st.cashouts.push({ uid: x.uid, name: x.name, amount: x.stack, mode: st.cfg.mode, month: x.month || 0, bought: x.bought });
  say(st, `${x.name} stands up with ${x.stack.toLocaleString('en-US')}`);
  st.seats[s] = null;
}

export function stand(st, uid, now) {
  const s = seatOf(st, uid);
  if (s === -1) return 'You are not seated';
  if (inHand(st, s) && st.hand.stage !== 'done') {
    // fold only if they could still act and someone else is still in; the last player in or an all-in player keeps their claim
    const others = Object.keys(st.hand.p).map(Number).filter((k) => k !== s && live(st, k)).length;
    if (canAct(st, s) && others > 0 && !st.hand.next) fold(st, s, now, 'folds');
    st.seats[s].leaving = true;
    return null;
  }
  cashOut(st, s);
  return null;
}

const SUIT_SYM = { s: '\u2660', h: '\u2665', d: '\u2666', c: '\u2663' };
const cardTxt = (c) => (c[0] === 'T' ? '10' : c[0]) + SUIT_SYM[c[1]];

// After a hand is over, anyone who was dealt in can turn one or both of their cards face up for the table.
export function showCards(st, uid, which) {
  const s = seatOf(st, uid), h = st.hand;
  if (s === -1) return 'You are not seated';
  if (!h || h.stage !== 'done' || !h.p[s]) return 'You can show your cards once the hand is over';
  if (h.shown && h.shown[s]) return null; // already face up at the showdown
  const idx = which === 'both' ? [0, 1] : (which === 0 || which === 1) ? [which] : null;
  if (!idx) return 'Pick which card to show';
  if (!h.reveal) h.reveal = {};
  const cur = h.reveal[s] || [false, false];
  const fresh = idx.filter((i) => !cur[i]);
  if (!fresh.length) return null;
  fresh.forEach((i) => { cur[i] = true; });
  h.reveal[s] = cur;
  say(st, `${st.seats[s].name} shows ${fresh.map((i) => cardTxt(h.p[s].cards[i])).join(' ')}`);
  return null;
}

export function setSitOut(st, uid, out, now) {
  const s = seatOf(st, uid);
  if (s === -1) return 'You are not seated';
  const x = st.seats[s];
  x.sitOut = out; x.timeouts = 0; x.sitOutSince = out ? now : 0;
  if (!out) schedule(st, now);
  return null;
}

export function addChips(st, uid, amount, now) {
  const s = seatOf(st, uid);
  if (s === -1) return 'You are not seated';
  const x = st.seats[s];
  if (inHand(st, s) && st.hand.stage !== 'done') return 'Add chips after this hand';
  if (x.stack + amount > st.cfg.maxBuy) return `Max ${st.cfg.maxBuy.toLocaleString('en-US')} at the table`;
  x.stack += amount; x.bought += amount; x.bustedAt = 0;
  say(st, `${x.name} adds ${amount.toLocaleString('en-US')}`);
  schedule(st, now);
  return null;
}

// ---------- host ----------
export function openTable(st, cfg, now) {
  if (st.cfg.open) return 'The table is already open';
  const c = st.cfg;
  c.mode = cfg.mode === 'points' ? 'points' : 'free';
  c.bb = cfg.bb; c.sb = cfg.sb; c.minBuy = cfg.minBuy; c.maxBuy = cfg.maxBuy; c.actionSec = cfg.actionSec;
  c.open = true; c.paused = true; c.started = false; c.closing = false; st.pendingBlinds = null;
  c.approval = ['busted', 'all', 'off'].includes(cfg.approval) ? cfg.approval : 'busted'; st.reqs = []; st.ok = {}; st.out = {}; st.banned = {}; // nothing deals until the host presses Start
  st.log = []; st.last = null;
  say(st, `Table open: ${c.mode === 'points' ? 'TZBETZ points' : 'free chips'}, blinds ${c.sb}/${c.bb}. Waiting for the host to start.`);
  schedule(st, now);
  return null;
}

export function closeTable(st, now) {
  if (!st.cfg.open) return 'The table is not open';
  st.cfg.closing = true;
  say(st, 'The host is closing the table after this hand');
  if (!st.hand) finishClose(st);
  return null;
}
// A table saved with a different number of seats (it used to be 10): cancel the hand, cash everyone out, start clean.
export function fixSeats(st, now) {
  if (st.seats.length === SEATS) return false;
  if (st.cfg.open) endNow(st, now);
  st.seats = Array(SEATS).fill(null); st.button = -1; st.hand = null; st.nextHandAt = 0;
  return true;
}
// Host "End now": cancel the hand in progress (everyone gets their bets back), stand everyone up, close the table.
export function endNow(st, now) {
  if (!st.cfg.open) return 'The table is not open';
  const h = st.hand;
  if (h && h.stage !== 'done') {
    for (const [k, pl] of Object.entries(h.p)) { const x = st.seats[Number(k)]; if (x) x.stack += pl.total; }
    say(st, 'Hand cancelled by the host, bets returned');
  }
  st.hand = null; st.nextHandAt = 0; st.last = null; st.pendingBlinds = null;
  finishClose(st);
  return null;
}
function finishClose(st) {
  for (let s = 0; s < st.seats.length; s++) if (st.seats[s]) cashOut(st, s);
  st.cfg.open = false; st.cfg.closing = false; st.cfg.paused = false; st.cfg.started = false; st.nextHandAt = 0;
  say(st, 'Table closed');
}

export function setPaused(st, paused, now) {
  if (!st.cfg.open) return 'The table is not open';
  const first = !paused && !st.cfg.started;
  st.cfg.paused = paused;
  if (!paused) st.cfg.started = true;
  say(st, paused ? 'Paused by the host after this hand' : first ? 'The host started the game!' : 'Game resumed');
  if (!paused) { schedule(st, now); if (first && st.nextHandAt) st.nextHandAt = now + PAUSE.firstStart; }
  return null;
}

export function setBlinds(st, sb, bb) {
  st.pendingBlinds = { sb, bb };
  if (!st.hand) applyBlinds(st);
  else say(st, `Blinds go to ${sb}/${bb} next hand`);
  return null;
}
function applyBlinds(st) {
  if (!st.pendingBlinds) return;
  st.cfg.sb = st.pendingBlinds.sb; st.cfg.bb = st.pendingBlinds.bb; st.pendingBlinds = null;
  say(st, `Blinds are now ${st.cfg.sb}/${st.cfg.bb}`);
}

export function kick(st, seat, now, blockToo) {
  const x = st.seats[seat];
  if (!x) return 'Nobody in that seat';
  if (blockToo && !x.bot) return block(st, x.uid, x.name, now);
  return stand(st, x.uid, now);
}

function schedule(st, now) {
  if (!st.hand && st.cfg.open && !st.cfg.paused && !st.cfg.closing && readyCount(st) >= 2 && !st.nextHandAt) st.nextHandAt = now + PAUSE.between;
}

// ---------- the hand ----------
export function startHand(st, now, rand) {
  st.nextHandAt = 0;
  applyBlinds(st);
  const seats = [];
  for (let s = 0; s < SEATS; s++) if (dealable(st, s)) seats.push(s);
  if (seats.length < 2) return false;
  st.handNo++;
  const button = nextSeat(st.button, (s) => dealable(st, s));
  st.button = button;
  const p = {};
  seats.forEach((s) => { p[s] = { cards: [], bet: 0, total: 0, folded: false, allin: false, acted: false, lvl: -1 }; });
  const h = st.hand = { id: st.handNo, dealUntil: now + seats.length * 2 * 120 + 450, deck: newDeck(rand), board: [], p, stage: 'preflop', currentBet: 0, minRaise: st.cfg.bb, lvl: 0, toAct: -1, deadline: 0, waitUntil: 0, next: null, sbSeat: -1, bbSeat: -1, shown: {} };
  const heads = seats.length === 2;
  const sbSeat = heads ? button : nextSeat(button, (s) => s in p);
  const bbSeat = nextSeat(sbSeat, (s) => s in p);
  h.sbSeat = sbSeat; h.bbSeat = bbSeat;
  say(st, `Hand #${st.handNo} · ${st.seats[button].name} has the button`);
  post(st, sbSeat, st.cfg.sb, 'small blind');
  post(st, bbSeat, st.cfg.bb, 'big blind');
  h.currentBet = Math.max(h.p[sbSeat].bet, h.p[bbSeat].bet, st.cfg.bb);
  // deal two cards each, starting left of the button
  for (let r = 0; r < 2; r++) { let s = button; for (let k = 0; k < seats.length; k++) { s = nextSeat(s, (x) => x in p); p[s].cards.push(h.deck.pop()); } }
  setTurn(st, nextSeat(bbSeat, (s) => canAct(st, s)), now);
  if (h.toAct === -1 || streetDone(st)) endStreet(st, now);
  return true;
}

function post(st, s, amount, what) {
  const x = st.seats[s], pl = st.hand.p[s];
  const a = Math.min(amount, x.stack);
  x.stack -= a; pl.bet += a; pl.total += a;
  if (x.stack === 0) pl.allin = true;
  say(st, `${x.name} posts ${what} ${a}`);
}

function setTurn(st, s, now) {
  const h = st.hand;
  h.toAct = s;
  if (s === -1) { h.deadline = 0; return; }
  const x = st.seats[s];
  const base = Math.max(now, h.dealUntil || 0); // the clock starts once the cards have been dealt out
  h.deadline = base + (x.sitOut || x.leaving ? 300 : x.bot ? 900 + Math.floor(Math.random() * 900) : st.cfg.actionSec * 1000);
}

// What the player in seat s may do right now.
export function legal(st, s) {
  const h = st.hand;
  if (!h || h.stage === 'done' || h.toAct !== s || h.waitUntil) return null;
  const x = st.seats[s], pl = h.p[s];
  const toCall = Math.max(0, h.currentBet - pl.bet);
  const call = Math.min(toCall, x.stack);
  const maxTo = pl.bet + x.stack;
  const reopen = !pl.acted || pl.lvl < h.lvl;
  const othersCanAct = Object.keys(h.p).some((k) => Number(k) !== s && canAct(st, Number(k)));
  const canRaise = reopen && x.stack > toCall && othersCanAct;
  const minTo = Math.min(maxTo, h.currentBet + h.minRaise);
  return { toCall, call, canCheck: toCall === 0, canRaise, minTo, maxTo, isBet: h.currentBet === 0, pot: potTotal(st) };
}

export function potTotal(st) { return st.hand ? Object.values(st.hand.p).reduce((t, pl) => t + pl.total, 0) : 0; }

function fold(st, s, now, word = 'folds') {
  const h = st.hand;
  h.p[s].folded = true;
  say(st, `${st.seats[s] ? st.seats[s].name : 'Player'} ${word}`);
  if (h.toAct === s) advance(st, s, now);
  else if (Object.keys(h.p).filter((k) => live(st, Number(k))).length <= 1) endStreet(st, now);
}

// action: fold | check | call | raise (to = total bet for this street) | allin
export function act(st, uid, action, to, now) {
  const s = seatOf(st, uid);
  if (s === -1) return 'You are not seated';
  const L = legal(st, s);
  if (!L) return 'Not your turn';
  const h = st.hand, x = st.seats[s], pl = h.p[s];
  x.timeouts = 0;
  if (action === 'allin') { if (L.canRaise && L.maxTo > h.currentBet) { action = 'raise'; to = L.maxTo; } else action = L.toCall > 0 ? 'call' : 'check'; }
  if (action === 'fold') { fold(st, s, now); return null; }
  if (action === 'check') {
    if (!L.canCheck) return 'You can\'t check, there is a bet';
    pl.acted = true; pl.lvl = h.lvl;
    say(st, `${x.name} checks`);
  } else if (action === 'call') {
    if (L.toCall === 0) return 'Nothing to call';
    const a = L.call;
    x.stack -= a; pl.bet += a; pl.total += a; pl.acted = true; pl.lvl = h.lvl;
    if (x.stack === 0) pl.allin = true;
    say(st, `${x.name} calls ${a.toLocaleString('en-US')}${pl.allin ? ' (all in)' : ''}`);
  } else if (action === 'raise') {
    to = Math.floor(Number(to));
    if (!L.canRaise) return 'You can only call or fold';
    if (!(to > h.currentBet)) return 'Raise must be bigger than the current bet';
    if (to > L.maxTo) return 'You don\'t have that many chips';
    if (to < L.minTo && to !== L.maxTo) return `Minimum is ${L.minTo.toLocaleString('en-US')}`;
    const add = to - pl.bet;
    const raiseBy = to - h.currentBet;
    x.stack -= add; pl.bet = to; pl.total += add; pl.acted = true;
    if (raiseBy >= h.minRaise) { h.minRaise = raiseBy; h.lvl++; }
    pl.lvl = h.lvl;
    const wasBet = h.currentBet === 0;
    h.currentBet = to;
    if (x.stack === 0) pl.allin = true;
    say(st, `${x.name} ${wasBet ? 'bets' : 'raises to'} ${to.toLocaleString('en-US')}${pl.allin ? ' (all in)' : ''}`);
  } else return 'Unknown action';
  advance(st, s, now);
  return null;
}

function streetDone(st) {
  const h = st.hand;
  const liveSeats = Object.keys(h.p).map(Number).filter((s) => live(st, s));
  if (liveSeats.length <= 1) return true;
  const actors = liveSeats.filter((s) => !h.p[s].allin);
  if (actors.length === 0) return true;
  if (actors.length === 1 && h.p[actors[0]].bet >= h.currentBet && liveSeats.length > 1) {
    // one player left with chips: only needs to act if facing a bet
    return true;
  }
  return actors.every((s) => h.p[s].acted && h.p[s].bet === h.currentBet);
}

function advance(st, from, now) {
  if (streetDone(st)) { endStreet(st, now); return; }
  const h = st.hand;
  const s = nextSeat(from, (k) => canAct(st, k) && (!h.p[k].acted || h.p[k].bet < h.currentBet));
  setTurn(st, s, now);
  if (s === -1) endStreet(st, now);
}

function endStreet(st, now) {
  const h = st.hand;
  h.toAct = -1; h.deadline = 0;
  for (const pl of Object.values(h.p)) { pl.bet = 0; pl.acted = false; pl.lvl = -1; }
  h.currentBet = 0; h.minRaise = st.cfg.bb; h.lvl = 0;
  const liveSeats = Object.keys(h.p).map(Number).filter((s) => live(st, s));
  if (liveSeats.length <= 1) { h.next = 'award'; h.waitUntil = now + 600; return; }
  const actors = liveSeats.filter((s) => !h.p[s].allin);
  const runout = actors.length <= 1;
  if (runout && !h.runout) { h.runout = true; h.shown = Object.fromEntries(liveSeats.map((s) => [s, true])); say(st, 'All in! Cards up'); }
  h.next = h.board.length === 0 ? 'flop' : h.board.length === 3 ? 'turn' : h.board.length === 4 ? 'river' : 'award';
  h.waitUntil = now + (runout ? PAUSE.runout : PAUSE.street);
}

function dealStreet(st, now) {
  const h = st.hand;
  h.deck.pop(); // burn
  const n = h.next === 'flop' ? 3 : 1;
  for (let i = 0; i < n; i++) h.board.push(h.deck.pop());
  h.stage = h.next;
  say(st, `${h.next[0].toUpperCase() + h.next.slice(1)}: ${h.board.join(' ')}`);
  h.next = null; h.waitUntil = 0;
  if (h.runout) { endStreet(st, now); return; }
  setTurn(st, nextSeat(st.button, (s) => canAct(st, s)), now);
  if (h.toAct === -1 || streetDone(st)) endStreet(st, now);
}

function award(st, now) {
  const h = st.hand;
  const seats = Object.keys(h.p).map(Number);
  const liveSeats = seats.filter((s) => live(st, s));
  const results = { hand: h.id, board: h.board.slice(), winners: [], shown: {} };
  if (liveSeats.length === 0) { // safety: give everyone their chips back
    seats.forEach((k) => { if (st.seats[k]) st.seats[k].stack += h.p[k].total; });
    say(st, 'Hand cancelled, chips returned');
    h.waitUntil = now + PAUSE.uncontested;
  } else if (liveSeats.length === 1) {
    const w = liveSeats[0], amt = potTotal(st);
    if (st.seats[w]) st.seats[w].stack += amt;
    results.winners.push({ seat: w, name: st.seats[w] ? st.seats[w].name : '?', amount: amt, hand: null });
    say(st, `${st.seats[w] ? st.seats[w].name : '?'} wins ${amt.toLocaleString('en-US')}`);
    h.waitUntil = now + PAUSE.uncontested;
  } else {
    const best = {};
    liveSeats.forEach((s) => { best[s] = bestHand(h.p[s].cards.concat(h.board)); results.shown[s] = { cards: h.p[s].cards, name: best[s].name, best: best[s].cards }; });
    h.shown = Object.fromEntries(liveSeats.map((s) => [s, true]));
    // side pots
    const rem = {}; seats.forEach((s) => { rem[s] = h.p[s].total; });
    const pots = [];
    while (true) {
      const contenders = liveSeats.filter((s) => rem[s] > 0);
      if (!contenders.length) break;
      const m = Math.min(...contenders.map((s) => rem[s]));
      let amt = 0;
      seats.forEach((s) => { const t = Math.min(rem[s], m); amt += t; rem[s] -= t; });
      pots.push({ amount: amt, eligible: contenders });
    }
    const leftover = seats.reduce((t, s) => t + rem[s], 0);
    if (leftover && pots.length) pots[pots.length - 1].amount += leftover;
    const won = {};
    pots.forEach((pot, i) => {
      const top = Math.max(...pot.eligible.map((s) => best[s].score));
      const ws = pot.eligible.filter((s) => best[s].score === top);
      // odd chips go to the first winner left of the button
      ws.sort((a, b) => ((a - st.button + SEATS) % SEATS) - ((b - st.button + SEATS) % SEATS));
      const share = Math.floor(pot.amount / ws.length);
      let odd = pot.amount - share * ws.length;
      ws.forEach((s) => { const a = share + (odd > 0 ? 1 : 0); if (odd > 0) odd--; won[s] = (won[s] || 0) + a; if (st.seats[s]) st.seats[s].stack += a; });
      if (pots.length > 1) say(st, `${i === 0 ? 'Main pot' : 'Side pot ' + i} (${pot.amount.toLocaleString('en-US')}): ${ws.map((s) => st.seats[s] ? st.seats[s].name : '?').join(', ')}`);
    });
    Object.entries(won).forEach(([s, a]) => {
      s = Number(s);
      results.winners.push({ seat: s, name: st.seats[s] ? st.seats[s].name : '?', amount: a, hand: best[s].name, best: best[s].cards });
      say(st, `${st.seats[s] ? st.seats[s].name : '?'} wins ${a.toLocaleString('en-US')} with ${best[s].name}`);
    });
    h.waitUntil = now + PAUSE.showdown;
  }
  st.last = results;
  h.stage = 'done'; h.next = 'cleanup'; h.toAct = -1; h.deadline = 0;
}

function cleanup(st, now) {
  st.hand = null;
  for (let s = 0; s < SEATS; s++) {
    const x = st.seats[s];
    if (!x) continue;
    if (x.leaving) { cashOut(st, s); continue; }
    if (x.timeouts >= 2 && !x.sitOut) { x.sitOut = true; x.sitOutSince = now; say(st, `${x.name} is sitting out`); }
    if (x.sitOut && x.sitOutSince && now - x.sitOutSince > 10 * 60000) { say(st, `${x.name} was away too long`); cashOut(st, s); continue; }
    if (x.bot && x.stack === 0) { x.stack = st.cfg.maxBuy; say(st, `${x.name} rebuys`); }
    if (x.stack === 0 && !x.bustedAt) { x.bustedAt = now; if (!x.bot) { ensure(st); st.out[x.uid] = now; delete st.ok[x.uid]; } }
    if (x.stack > 0) x.bustedAt = 0;
  }
  applyBlinds(st);
  if (st.cfg.closing) { finishClose(st); return; }
  schedule(st, now);
}

function timeout(st, now, rand) {
  const h = st.hand, s = h.toAct;
  const x = st.seats[s];
  if (x && x.bot && !x.leaving) { botMove(st, s, now, rand); return; }
  const L = legal(st, s);
  if (x && !x.sitOut && !x.leaving) x.timeouts++;
  if (L && L.canCheck) { h.p[s].acted = true; h.p[s].lvl = h.lvl; say(st, `${x ? x.name : 'Player'} checks (time)`); advance(st, s, now); }
  else fold(st, s, now, x && (x.sitOut || x.leaving) ? 'folds' : 'folds (time)');
}

// Practice bots (free chips tables only): simple, a little loose, never sit out.
function botMove(st, s, now, rand) {
  const L = legal(st, s), x = st.seats[s];
  if (!L) return;
  const r = (rand || ((n) => Math.floor(Math.random() * n)))(100);
  const pl = st.hand.p[s];
  const strength = st.hand.board.length ? bestHand(pl.cards.concat(st.hand.board)).score / Math.pow(15, 5) : (val(pl.cards[0]) + val(pl.cards[1]) + (pl.cards[0][0] === pl.cards[1][0] ? 12 : 0)) / 5;
  let a = 'fold', to = 0;
  if (L.canCheck) a = (L.canRaise && (r < 12 || strength >= 2 && r < 45)) ? 'raise' : 'check';
  else if (L.toCall <= x.stack * 0.3 || strength >= 2) a = (L.canRaise && strength >= 3 && r < 35) ? 'raise' : (r < 85 || strength >= 1 ? 'call' : 'fold');
  else a = r < 25 ? 'call' : 'fold';
  if (a === 'raise') to = Math.min(L.maxTo, Math.max(L.minTo, Math.floor((L.pot + L.toCall) * 0.6) + pl.bet + L.toCall));
  if (act(st, x.uid, a, to, now)) act(st, x.uid, L.canCheck ? 'check' : 'fold', 0, now);
}

// Run anything that is due. Returns true if the state changed.
export function tick(st, now, rand) {
  let changed = false;
  ensure(st);
  if (st.reqs.some((r) => now - r.at >= REQ_MS)) { st.reqs = st.reqs.filter((r) => now - r.at < REQ_MS); changed = true; }
  for (const uid of Object.keys(st.ok)) if (st.ok[uid].bust && now - st.ok[uid].at >= OK_MS) { delete st.ok[uid]; changed = true; }
  for (let guard = 0; guard < 50; guard++) {
    const h = st.hand;
    if (!h) {
      for (let s = 0; s < SEATS; s++) { const x = st.seats[s]; if (x && x.stack === 0 && x.bustedAt && now - x.bustedAt >= BUST_MS) { say(st, `${x.name} is out of chips and leaves the table`); cashOut(st, s); changed = true; } }
      if (st.nextHandAt && now >= st.nextHandAt) {
        st.nextHandAt = 0;
        if (st.cfg.open && !st.cfg.paused && !st.cfg.closing && readyCount(st) >= 2) { startHand(st, now, rand); changed = true; continue; }
        changed = true;
      }
      break;
    }
    if (h.waitUntil) {
      if (now < h.waitUntil) break;
      const n = h.next;
      h.waitUntil = 0;
      if (n === 'award') award(st, now);
      else if (n === 'cleanup') cleanup(st, now);
      else dealStreet(st, now);
      changed = true; continue;
    }
    if (h.toAct !== -1 && h.deadline && now >= h.deadline) { timeout(st, now, rand); changed = true; continue; }
    break;
  }
  return changed;
}

// When the server should wake up next (ms timestamp) or 0.
export function nextWake(st) {
  const h = st.hand;
  if (!h) { const busts = st.seats.filter((x) => x && x.stack === 0 && x.bustedAt).map((x) => x.bustedAt + BUST_MS); const all = busts.concat(st.nextHandAt ? [st.nextHandAt] : []); return all.length ? Math.min(...all) : 0; }
  if (h.waitUntil) return h.waitUntil;
  if (h.toAct !== -1 && h.deadline) return h.deadline;
  return 0;
}

// What one viewer sees (only their own hole cards, until showdown).
export function view(st, uid, now) {
  ensure(st);
  const h = st.hand;
  const me = uid ? seatOf(st, uid) : -1;
  const seats = st.seats.map((x, s) => {
    if (!x) return null;
    const pl = h && h.p[s];
    const showCards = pl && (s === me || (h.shown && h.shown[s]));
    return {
      name: x.name, avatar: x.avatar, bot: Boolean(x.bot), stack: x.stack, sitOut: x.sitOut, leaving: x.leaving, bustAt: x.stack === 0 && x.bustedAt ? x.bustedAt + BUST_MS : 0,
      inHand: Boolean(pl), folded: Boolean(pl && pl.folded), allin: Boolean(pl && pl.allin), bet: pl ? pl.bet : 0,
      cards: pl ? pl.cards.map((c, i) => (showCards || (h.reveal && h.reveal[s] && h.reveal[s][i]) ? c : null)) : [],
    };
  });
  const L = me !== -1 ? legal(st, me) : null;
  const best = me !== -1 && h && h.p[me] && h.board.length ? bestHand(h.p[me].cards.concat(h.board)).name : null;
  return {
    t: 'state', now,
    cfg: { ...st.cfg, pendingBlinds: st.pendingBlinds },
    seats, me, button: st.button, handNo: st.handNo,
    hand: h ? { id: h.id, board: h.board, stage: h.stage, toAct: h.toAct, deadline: h.deadline, pot: potTotal(st) - Object.values(h.p).reduce((t, p) => t + p.bet, 0), total: potTotal(st), sb: h.sbSeat, bb: h.bbSeat } : null,
    legal: L, best,
    canShow: Boolean(me !== -1 && h && h.stage === 'done' && h.p[me] && !(h.shown && h.shown[me])),
    revealed: me !== -1 && h && h.reveal && h.reveal[me] ? h.reveal[me] : [false, false],
    mine: uid ? { pending: Boolean(st.reqs && st.reqs.find((r) => r.uid === uid)), approved: Boolean(st.ok && st.ok[uid]), blocked: Boolean(st.banned && st.banned[uid]), need: gate(st, uid, false) === 'approve' } : null,
    nextHandAt: st.nextHandAt,
    last: st.last && (!h || h.stage === 'done') ? st.last : null,
    log: st.log.slice(-14),
  };
}
