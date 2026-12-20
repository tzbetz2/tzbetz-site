// TZBETZ games: Keno played with real TZBETZ points (this month's balance). Draws happen here on the server, never in the browser.
import { json, db, currentUser, monthPoints, randomId } from './accounts.js';
import { monthWindow, pointsOpen } from './core.js';

export const GAMES = {
  minBet: 1,
  maxWin: 10000, // most points one round can pay back (bet included). Change this one number to raise or lower it.
};

// Same payouts as Roobet / Stake Keno. KENO[risk][picks - 1][hits] = multiplier. About 99% back over time.
export const KENO = {"classic":[[0,3.96],[0,1.9,4.5],[0,1,3.1,10.4],[0,0.8,1.8,5,22.5],[0,0.25,1.4,4.1,16.5,36],[0,0,1,3.68,7,16.5,40],[0,0,0.47,3,4.5,14,31,60],[0,0,0,2.2,4,13,22,55,70],[0,0,0,1.55,3,8,15,44,60,85],[0,0,0,1.4,2.25,4.5,8,17,50,80,100]],"low":[[0.7,1.85],[0,2,3.8],[0,1.1,1.38,26],[0,0,2.2,7.9,90],[0,0,1.5,4.2,13,300],[0,0,1.1,2,6.2,100,700],[0,0,1.1,1.6,3.5,15,225,700],[0,0,1.1,1.5,2,5.5,39,100,800],[0,0,1.1,1.3,1.7,2.5,7.5,50,250,1000],[0,0,1.1,1.2,1.3,1.8,3.5,13,50,250,1000]],"medium":[[0.4,2.75],[0,1.8,5.1],[0,0,2.8,50],[0,0,1.7,10,100],[0,0,1.4,4,14,390],[0,0,0,3,9,180,710],[0,0,0,2,7,30,400,800],[0,0,0,2,4,11,67,400,900],[0,0,0,2,2.5,5,15,100,500,1000],[0,0,0,1.6,2,4,7,26,100,500,1000]],"high":[[0,3.96],[0,0,17.1],[0,0,0,81.5],[0,0,0,10,259],[0,0,0,4.5,48,450],[0,0,0,0,11,350,710],[0,0,0,0,7,90,400,800],[0,0,0,0,5,20,270,600,900],[0,0,0,0,4,11,56,500,800,1000],[0,0,0,0,3.5,8,13,63,500,800,1000]]};
const SIZE = 40, DRAW = 10;

function rand(n) { const a = new Uint32Array(1); const lim = Math.floor(0x100000000 / n) * n; let x; do { crypto.getRandomValues(a); x = a[0]; } while (x >= lim); return x % n; }
function drawKeno() { const pool = Array.from({ length: SIZE }, (_, i) => i + 1); for (let i = pool.length - 1; i > 0; i--) { const j = rand(i + 1); [pool[i], pool[j]] = [pool[j], pool[i]]; } return pool.slice(0, DRAW); }

export async function playKeno(request, env) {
  const me = await currentUser(request, env);
  if (!me) return json({ error: 'Log in to play with TZBETZ points' }, 401);
  if (!pointsOpen() && !me.admin) return json({ error: 'TZBETZ points games open Jan 1. Play demo for now.' }, 403);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'Bad request' }, 400); }
  const risk = String(body.risk || '');
  const bet = Number(body.bet);
  const picks = Array.isArray(body.picks) ? body.picks.map(Number) : [];
  if (!KENO[risk]) return json({ error: 'Pick a risk level' }, 400);
  if (!Number.isInteger(bet) || bet < GAMES.minBet || bet > 10000000) return json({ error: 'Type a whole number of points to bet' }, 400);
  if (!picks.length || picks.length > 10 || new Set(picks).size !== picks.length || picks.some((n) => !Number.isInteger(n) || n < 1 || n > SIZE)) return json({ error: 'Pick 1 to 10 numbers' }, 400);

  const d = await db(env);
  const now = Date.now();
  const last = await d.prepare("SELECT MAX(created_at) AS t FROM points WHERE user_id = ? AND source = 'keno' AND created_at > ?").bind(me.id, now - 2000).first();
  if (last && last.t && now - Number(last.t) < 300) return json({ error: 'Slow down a little' }, 429);

  const drawn = drawKeno();
  const hits = picks.filter((n) => drawn.includes(n)).length;
  const mult = KENO[risk][picks.length - 1][hits] || 0;
  const win = Math.min(Math.floor(bet * mult), GAMES.maxWin);
  const net = win - bet;
  const m = monthWindow(new Date(now));
  const note = `Keno ${risk} · ${picks.length} picks · ${hits} hits · ${mult}x`;
  // One statement: only saves if this month's balance covers the bet, so two quick bets can't spend the same points.
  const r = await d.prepare("INSERT INTO points (user_id, amount, source, note, ref, created_at) SELECT ?, ?, 'keno', ?, ?, ? WHERE (SELECT COALESCE(SUM(amount), 0) FROM points WHERE user_id = ? AND created_at >= ? AND created_at < ?) >= ?")
    .bind(me.id, net, note, 'keno:' + randomId(9), now, me.id, m.start.getTime(), m.end.getTime(), bet).run();
  if (!r.meta || !r.meta.changes) return json({ error: 'Not enough TZBETZ points for that bet', balance: await monthPoints(env, me.id) }, 400);
  return json({ drawn, hits, mult, win, net, capped: win < Math.floor(bet * mult), balance: await monthPoints(env, me.id) });
}
