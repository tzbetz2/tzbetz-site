// GET /api/rank?u=username  -> one player's place, gap to the next spot and raffle tickets. (Cloudflare Pages Function)
// Only ever returns details about the name searched, never the full list.
import { CONFIG, monthWindow, weekWindow, getRoobetPlayers } from '../../lib/core.js';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export async function onRequestGet({ request, env }) {
  const q = (new URL(request.url).searchParams.get('u') || '').trim().toLowerCase();
  if (!q || q.length > 40) return json({ error: 'Type your Roobet username' }, 400);
  try {
    const now = new Date();
    const m = monthWindow(now), w = weekWindow(now);
    const [monthly, weekly] = await Promise.all([getRoobetPlayers(env, m.start, m.end), w.paused ? Promise.resolve([]) : getRoobetPlayers(env, w.start, w.end)]);
    const prizes = CONFIG.roobetPrizes;
    const i = monthly.findIndex((p) => p.username.toLowerCase() === q);
    const wk = weekly.find((p) => p.username.toLowerCase() === q);
    const tickets = wk ? Math.floor(wk.weighted / CONFIG.ticketEvery) : 0;
    const lastPaid = prizes.length - 1;
    if (i === -1) {
      const cut = monthly[lastPaid];
      return json({ found: false, tickets, toLastPaid: cut ? Math.floor(cut.weighted) + 1 : 1, lastPrize: prizes[lastPaid], lastPlace: lastPaid + 1 });
    }
    const me = monthly[i];
    const above = monthly[i - 1];
    const cut = monthly[lastPaid];
    return json({
      found: true,
      rank: i + 1,
      weighted: me.weighted,
      prize: prizes[i] || 0,
      gapToNext: above ? Math.floor(above.weighted - me.weighted) + 1 : 0,
      nextPrize: above ? (prizes[i - 1] || 0) : 0,
      leadBy: i === 0 && monthly[1] ? Math.floor(me.weighted - monthly[1].weighted) : 0,
      toLastPaid: i > lastPaid && cut ? Math.floor(cut.weighted - me.weighted) + 1 : 0,
      lastPrize: prizes[lastPaid],
      lastPlace: lastPaid + 1,
      tickets,
    });
  } catch (e) {
    return json({ error: 'Leaderboard is updating, try again in a minute' }, 503);
  }
}
