// GET /api/previous -> the final top 15 of the last finished leaderboard (last 2-week cycle, or December for the first cycle). It never changes once it is over, so it is cached for a while.
import { prevRaceWindow, raceLabel, mask, getRoobetPlayers } from '../../lib/core.js';

const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=120, s-maxage=300' };

export async function onRequestGet({ env }) {
  try {
    const now = new Date();
    const prev = prevRaceWindow(now);
    const label = raceLabel(prev);
    const list = (await getRoobetPlayers(env, prev.start, prev.end)).filter((p) => p.weighted > 0).slice(0, 15);
    return new Response(JSON.stringify({ label, list: list.map((p) => ({ name: mask(p.username), weighted: Math.round(p.weighted) })) }), { headers: H });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Last month is loading, try again in a minute' }), { status: 503, headers: { ...H, 'Cache-Control': 'no-store' } });
  }
}
