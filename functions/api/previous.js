// GET /api/previous -> the final top 15 of last month's leaderboard. It never changes once the month is over, so it is cached for a while.
import { monthWindow, mask, getRoobetPlayers } from '../../lib/core.js';

const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300, s-maxage=3600' };

export async function onRequestGet({ env }) {
  try {
    const now = new Date();
    const prev = monthWindow(new Date(monthWindow(now).start.getTime() - 86400000));
    const label = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', month: 'long', year: 'numeric' }).format(new Date(prev.start.getTime() + 43200000));
    const list = (await getRoobetPlayers(env, prev.start, prev.end)).filter((p) => p.weighted > 0).slice(0, 15);
    return new Response(JSON.stringify({ label, list: list.map((p) => ({ name: mask(p.username), weighted: Math.round(p.weighted) })) }), { headers: H });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Last month is loading, try again in a minute' }), { status: 503, headers: { ...H, 'Cache-Control': 'no-store' } });
  }
}
