// tzbetz-poker: the live Hold'em table. One Durable Object = one table ("main").
// The tzbetz.net site checks who you are, then passes your connection here (x-tz-user header). This worker has no public address.
import { DurableObject } from 'cloudflare:workers';
import * as E from './engine.js';

const TZ = 'America/Vancouver';
const POINTS_START = [2027, 1, 1]; // real points open for everyone at 12:00 AM Vancouver time
const MIN_BUY = 100;

function zonedMidnight(y, m, d, tz) {
  const guess = Date.UTC(y, m, d);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(guess));
  const g = (t) => Number(parts.find((x) => x.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
  return new Date(guess - (asUtc - guess));
}
function monthWindow(now) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric' }).formatToParts(new Date(now));
  const y = Number(parts.find((x) => x.type === 'year').value), m = Number(parts.find((x) => x.type === 'month').value) - 1;
  return { start: zonedMidnight(y, m, 1, TZ).getTime(), end: zonedMidnight(y, m + 1, 1, TZ).getTime() };
}
const pointsOpen = (now) => now >= zonedMidnight(POINTS_START[0], POINTS_START[1] - 1, POINTS_START[2], TZ).getTime();
function rid(n = 9) { const a = new Uint8Array(n); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' }[c])); }
function rand(n) { const a = new Uint32Array(1); const lim = Math.floor(0x100000000 / n) * n; let x; do { crypto.getRandomValues(a); x = a[0]; } while (x >= lim); return x % n; }
const REACTIONS = ['\u{1F602}', '\u{1F525}', '\u{1F60E}', '\u{1F62D}', '\u{1F480}', '\u{1F44F}', '\u{1F911}', '\u{1F64F}'];
const int = (v) => (Number.isFinite(Number(v)) ? Math.floor(Number(v)) : NaN);

export class PokerTable extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.st = null; this.chat = []; this.muted = []; this.gap = new Map();
    ctx.blockConcurrencyWhile(async () => { this.st = (await ctx.storage.get('st')) || E.freshState(); E.ensure(this.st);
      const cs = await ctx.storage.get('chat'); if (cs && Array.isArray(cs.msgs)) { this.chat = cs.msgs.slice(-40); this.muted = Array.isArray(cs.muted) ? cs.muted : []; }
      if (E.fixSeats(this.st, Date.now())) {
        for (const c of this.st.cashouts) if (!c.ref) c.ref = 'poker-out:' + rid();
        await ctx.storage.put('st', this.st);
        await ctx.storage.setAlarm(Date.now() + 100); // the alarm pays the cash-outs
      }
    });
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch (e) {}
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a websocket', { status: 426 });
    let user = null;
    try { user = JSON.parse(request.headers.get('x-tz-user') || 'null'); } catch (e) {}
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(user && user.uid ? { uid: String(user.uid), name: String(user.name || 'Player').slice(0, 24), avatar: user.avatar || null, admin: Boolean(user.admin) } : null);
    this.send(server, { t: 'chatlog', msgs: this.chat, muted: this.isMuted(user && user.uid) });
    return new Response(null, { status: 101, webSocket: client });
  }

  who(ws) { try { return ws.deserializeAttachment(); } catch (e) { return null; } }

  send(ws, extra) {
    const u = this.who(ws);
    try {
      const v = E.view(this.st, u && u.uid, Date.now());
      v.you = u ? { uid: u.uid, name: u.name, admin: u.admin } : null;
      v.watchers = this.ctx.getWebSockets().length;
      if (u && u.admin) { v.reqs = this.st.reqs || []; v.banned = Object.entries(this.st.banned || {}).map(([uid, name]) => ({ uid, name })); }
      v.pointsOpen = pointsOpen(Date.now());
      ws.send(JSON.stringify(v));
      if (extra) ws.send(JSON.stringify(extra));
    } catch (e) {}
  }
  broadcast() { for (const ws of this.ctx.getWebSockets()) this.send(ws); }

  async webSocketMessage(ws, raw) {
    if (raw === 'ping') return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const u = this.who(ws);
    const now = Date.now();
    const st = this.st;
    let err = null, ok = null;
    const needUser = () => { if (!u) { err = 'Log in on tzbetz.net to play'; return false; } return true; };
    const host = () => { if (!u || !u.admin) { err = 'Only the host can do that'; return false; } return true; };
    if (m.t === 'chat' || m.t === 'emoji' || m.t === 'mute') { await this.social(ws, u, m, now); return; }
    E.tick(st, now, rand);
    switch (m.t) {
      case 'sit': {
        if (!needUser()) break;
        const seat = int(m.seat), amount = int(m.amount);
        if (!st.cfg.open) { err = 'The table is closed. Wait for the host to open it.'; break; }
        if (!(amount >= st.cfg.minBuy && amount <= st.cfg.maxBuy)) { err = `Buy in between ${st.cfg.minBuy.toLocaleString('en-US')} and ${st.cfg.maxBuy.toLocaleString('en-US')}`; break; }
        if (st.seats[seat] || E.seatOf(st, u.uid) !== -1) { err = st.seats[seat] ? 'That seat is taken' : 'You already have a seat'; break; }
        const g = E.gate(st, u.uid, u.admin);
        if (g === 'banned') { err = 'The host removed you from this table'; break; }
        if (g === 'approve') { E.request(st, u, 'sit', seat, amount, now); ok = { t: 'ok', what: 'requested' }; break; }
        let month = 0;
        if (st.cfg.mode === 'points') {
          if (!pointsOpen(now) && !u.admin) { err = 'TZBETZ points games open Jan 1. The host can open a free chips table until then.'; break; }
          const r = await this.charge(u, amount, now);
          if (r.err) { err = r.err; break; }
          month = r.month;
          // things may have changed while we talked to the database
          if (!st.cfg.open || st.cfg.mode !== 'points' || st.seats[seat] || E.seatOf(st, u.uid) !== -1) { await this.pay({ uid: u.uid, amount, month, note: 'Poker buy-in returned' }, Date.now()); err = 'Seat was taken, your points are back'; break; }
        }
        err = E.sit(st, seat, { uid: u.uid, name: u.name, avatar: u.avatar, month }, amount, Date.now());
        if (err && st.cfg.mode === 'points') await this.pay({ uid: u.uid, amount, month, note: 'Poker buy-in returned' }, Date.now());
        if (!err) { E.consume(st, u.uid); ok = { t: 'ok', what: 'sat' }; }
        break;
      }
      case 'add': {
        if (!needUser()) break;
        const amount = int(m.amount), s = E.seatOf(st, u.uid);
        if (s === -1) { err = 'You are not seated'; break; }
        if (!(amount >= 1)) { err = 'Type how many chips to add'; break; }
        const g2 = E.gate(st, u.uid, u.admin);
        if (g2 === 'banned') { err = 'The host removed you from this table'; break; }
        if (g2 === 'approve') { E.request(st, u, 'add', s, amount, now); ok = { t: 'ok', what: 'requested' }; break; }
        if (st.hand && st.hand.p[s] && st.hand.stage !== 'done') { err = 'Add chips after this hand'; break; }
        if (st.seats[s].stack + amount > st.cfg.maxBuy) { err = `Max ${st.cfg.maxBuy.toLocaleString('en-US')} at the table`; break; }
        if (st.cfg.mode === 'points') {
          const r = await this.charge(u, amount, now);
          if (r.err) { err = r.err; break; }
          const e2 = E.addChips(st, u.uid, amount, Date.now());
          if (e2) { await this.pay({ uid: u.uid, amount, month: r.month, note: 'Poker add-on returned' }, Date.now()); err = e2; }
        } else err = E.addChips(st, u.uid, amount, now);
        if (!err) { E.consume(st, u.uid); ok = { t: 'ok', what: 'added' }; }
        break;
      }
      case 'stand': if (needUser()) err = E.stand(st, u.uid, now); break;
      case 'sitout': if (needUser()) err = E.setSitOut(st, u.uid, Boolean(m.out), now); break;
      case 'act': if (needUser()) err = E.act(st, u.uid, String(m.action || ''), int(m.to), now); break;
      case 'open': {
        if (!host()) break;
        const c = m.cfg || {};
        const bb = int(c.bb), sb = int(c.sb ?? Math.floor(bb / 2)), minBuy = int(c.minBuy), maxBuy = int(c.maxBuy), actionSec = int(c.actionSec || 20);
        if (!(bb >= 2 && bb <= 100000 && sb >= 1 && sb <= bb)) { err = 'Check the blinds'; break; }
        if (!(minBuy >= MIN_BUY && maxBuy >= minBuy && maxBuy <= 1000000)) { err = `Buy-in must be at least ${MIN_BUY} and max can't be below min`; break; }
        if (!(actionSec >= 10 && actionSec <= 90)) { err = 'Timer must be 10 to 90 seconds'; break; }
        err = E.openTable(st, { mode: c.mode, sb, bb, minBuy, maxBuy, actionSec, approval: c.approval }, now);
        if (!err) { st.cfg.month = monthWindow(now).start; this.chat = []; this.muted = []; await this.saveChat(); this.sendAll({ t: 'chatlog', msgs: [] }); }
        break;
      }
      case 'close': if (host()) err = E.closeTable(st, now); break;
      case 'endnow': if (host()) err = E.endNow(st, now); break;
      case 'pause': if (host()) err = E.setPaused(st, Boolean(m.paused), now); break;
      case 'blinds': {
        if (!host()) break;
        const bb = int(m.bb), sb = int(m.sb ?? Math.floor(bb / 2));
        if (!(bb >= 2 && bb <= 100000 && sb >= 1 && sb <= bb)) { err = 'Check the blinds'; break; }
        err = E.setBlinds(st, sb, bb);
        break;
      }
      case 'show': if (needUser()) err = E.showCards(st, u.uid, m.which === 'both' ? 'both' : int(m.which)); break;
      case 'kick': if (host()) err = E.kick(st, int(m.seat), now, Boolean(m.block)); break;
      case 'approve': if (host()) err = E.approve(st, String(m.uid || ''), now); break;
      case 'deny': if (host()) err = E.deny(st, String(m.uid || '')); break;
      case 'block': { if (!host()) break; const uid = String(m.uid || ''), r = (st.reqs || []).find((x) => x.uid === uid), seat = E.seatOf(st, uid); err = E.block(st, uid, r ? r.name : (seat !== -1 ? st.seats[seat].name : String(m.name || 'Player')), now); break; }
      case 'unblock': if (host()) err = E.unblock(st, String(m.uid || '')); break;
      case 'approval': if (host()) err = E.setApproval(st, String(m.mode || '')); break;
      case 'bot': {
        if (!host()) break;
        if (!st.cfg.open) { err = 'Open the table first'; break; }
        if (st.cfg.mode !== 'free') { err = 'Test bots are only for free chips tables'; break; }
        const seat = st.seats.findIndex((x) => !x);
        if (seat === -1) { err = 'The table is full'; break; }
        const n = st.seats.filter((x) => x && x.bot).length + 1;
        err = E.sit(st, seat, { uid: 'bot:' + rid(6), name: 'Bot ' + n, bot: true }, st.cfg.maxBuy, now);
        break;
      }
      default: return;
    }
    E.tick(st, Date.now(), rand);
    await this.settle();
    if (err) this.send(ws, { t: 'err', msg: err });
    else if (ok) this.send(ws, ok);
    this.broadcast();
  }

  // ---------- table chat and reactions (kept light: no table save, no full state push) ----------
  isMuted(uid) { return Boolean(uid) && this.muted.includes(String(uid)); }
  async saveChat() { try { await this.ctx.storage.put('chat', { msgs: this.chat.slice(-40), muted: this.muted.slice(-200) }); } catch (e) {} }
  sendAll(obj) { const s = JSON.stringify(obj); for (const w of this.ctx.getWebSockets()) { try { w.send(s); } catch (e) {} } }
  tooFast(uid, kind, ms, now) { const k = uid + ':' + kind, last = this.gap.get(k) || 0; if (now - last < ms) return true; this.gap.set(k, now); if (this.gap.size > 500) this.gap.clear(); return false; }

  async social(ws, u, m, now) {
    const fail = (msg) => { try { ws.send(JSON.stringify({ t: 'err', msg })); } catch (e) {} };
    if (!u) return fail('Log in on tzbetz.net to chat');
    if (m.t === 'mute') {
      if (!u.admin) return fail('Only the host can do that');
      const target = String(m.uid || '').slice(0, 64);
      if (!target || target === u.uid) return;
      const on = Boolean(m.on);
      this.muted = this.muted.filter((x) => x !== target);
      if (on) this.muted.push(target);
      await this.saveChat();
      for (const w of this.ctx.getWebSockets()) { const x = this.who(w); if (x && x.uid === target) { try { w.send(JSON.stringify({ t: 'muted', on })); } catch (e) {} } }
      try { ws.send(JSON.stringify({ t: 'ok', what: on ? 'muted' : 'unmuted' })); } catch (e) {}
      return;
    }
    if (m.t === 'chat') {
      if (this.isMuted(u.uid)) return fail('The host has muted you in chat');
      let text = String(m.text == null ? '' : m.text).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!text) return;
      if (/https?:|www\.|[a-z0-9-]{2,}\.(com|net|org|gg|tv|io|ly|co|me|xyz|bet|casino|cc)\b/i.test(text)) return fail('Links are not allowed in table chat');
      if (this.tooFast(u.uid, 'chat', 1200, now)) return fail('Slow down a little');
      const msg = { id: now.toString(36) + rid(3), uid: u.uid, name: u.name, avatar: u.avatar || null, host: Boolean(u.admin), text, at: now, seat: E.seatOf(this.st, u.uid) };
      this.chat.push(msg); if (this.chat.length > 40) this.chat.splice(0, this.chat.length - 40);
      await this.saveChat();
      this.sendAll({ t: 'chat', m: msg });
      return;
    }
    if (m.t === 'emoji') {
      const e = String(m.e || '');
      if (!REACTIONS.includes(e)) return;
      const seat = E.seatOf(this.st, u.uid);
      if (seat === -1) return fail('Take a seat to send reactions');
      if (this.isMuted(u.uid)) return;
      if (this.tooFast(u.uid, 'emoji', 900, now)) return;
      this.sendAll({ t: 'react', seat, uid: u.uid, e, at: now });
    }
  }

  async webSocketClose(ws, code) { try { ws.close(code, 'bye'); } catch (e) {} }
  async webSocketError() {}

  async alarm() {
    const st = this.st, now = Date.now();
    // points tables close themselves when a new month starts (the board resets)
    if (st.cfg.open && st.cfg.mode === 'points' && st.cfg.month && monthWindow(now).start !== st.cfg.month && !st.cfg.closing) E.closeTable(st, now);
    E.tick(st, now, rand);
    await this.settle();
    this.broadcast();
  }

  // Take points for a buy-in (only if this month's balance covers it).
  async charge(u, amount, now) {
    if (!this.env.DB) return { err: 'Points are not connected yet' };
    const m = monthWindow(now);
    try {
      const r = await this.env.DB.prepare("INSERT INTO points (user_id, amount, source, note, ref, created_at) SELECT ?, ?, 'poker', 'Poker buy-in', ?, ? WHERE (SELECT COALESCE(SUM(amount), 0) FROM points WHERE user_id = ? AND created_at >= ? AND created_at < ?) >= ?")
        .bind(u.uid, -amount, 'poker-in:' + rid(), now, u.uid, m.start, m.end, amount).run();
      if (!r.meta || !r.meta.changes) return { err: 'Not enough TZBETZ points for that buy-in' };
      return { month: m.start };
    } catch (e) { return { err: 'Could not reach your points, try again' }; }
  }

  // Pay chips back as points. Cash-outs from last month's session are dated in that month.
  async pay(c, now) {
    if (!this.env.DB) throw new Error('no DB');
    const m = monthWindow(c.month || now);
    const at = now < m.end ? now : m.end - 1;
    const ref = c.ref || 'poker-out:' + rid();
    const seen = c.ref ? await this.env.DB.prepare('SELECT 1 AS x FROM points WHERE ref = ?').bind(ref).first() : null;
    if (!seen) await this.env.DB.prepare("INSERT INTO points (user_id, amount, source, note, ref, created_at) VALUES (?, ?, 'poker', ?, ?, ?)").bind(c.uid, c.amount, c.note || 'Poker cash-out', ref, at).run();
  }

  // Pay out anyone who left, save, and set the next wake-up.
  async settle() {
    const st = this.st, now = Date.now();
    let retry = false;
    const keep = [];
    for (const c of st.cashouts) {
      if (c.mode !== 'points' || c.amount <= 0) continue;
      if (!c.ref) c.ref = 'poker-out:' + rid();
      try { await this.pay({ ...c, note: `Poker cash-out (bought ${Number(c.bought || 0).toLocaleString('en-US')})` }, now); } catch (e) { keep.push(c); retry = true; }
    }
    st.cashouts = keep;
    await this.ctx.storage.put('st', st);
    let wake = E.nextWake(st);
    if (retry) wake = wake ? Math.min(wake, now + 10000) : now + 10000;
    if (st.cfg.open && st.cfg.mode === 'points') { const end = monthWindow(now).end; wake = wake ? Math.min(wake, end + 1000) : end + 1000; }
    if (wake) await this.ctx.storage.setAlarm(Math.max(wake, now + 50));
    else await this.ctx.storage.deleteAlarm();
  }
}

export default {
  async fetch() { return new Response('Not found', { status: 404 }); },
};
