// GET /api/names -> full Roobet usernames for the host only (the public pages show them masked like "Ga•••0").
// Private and never cached: the public leaderboard data stays masked for everyone else.
import { raceWindow, prevRaceWindow, monthWindow, weekWindow, mask, getRoobetPlayers } from '../../lib/core.js';
import { currentUser } from '../../lib/accounts.js';

const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' };
const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: H });

export async function onRequestGet({ request, env }) {
  let admin = false;
  try { const me = env.DB ? await currentUser(request, env) : null; admin = Boolean(me && me.admin); } catch (e) { admin = false; }
  if (!admin) return out({}, 403);
  const now = new Date();
  const m = raceWindow(now), pm = prevRaceWindow(now), mo = monthWindow(now), w = weekWindow(now);
  const jobs = [getRoobetPlayers(env, m.start, m.end), getRoobetPlayers(env, pm.start, pm.end), getRoobetPlayers(env, mo.start, mo.end)];
  if (!w.paused) jobs.push(getRoobetPlayers(env, w.start, w.end));
  const res = await Promise.allSettled(jobs);
  const seen = {};
  for (const r of res) {
    if (r.status !== 'fulfilled') continue;
    for (const p of r.value) { const k = mask(p.username); (seen[k] = seen[k] || new Set()).add(p.username); }
  }
  // a masked name that fits two different players stays masked (we can't tell which one it is)
  const names = {};
  for (const [k, set] of Object.entries(seen)) if (set.size === 1) names[k] = [...set][0];
  return out({ names });
}
