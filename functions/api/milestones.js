// GET /api/milestones -> every player's wager progress for the month. Hidden from everyone but the host until it opens.
import { CONFIG, monthWindow, mask, getRoobetPlayers, milestonesOpen } from '../../lib/core.js';
import { currentUser } from '../../lib/accounts.js';

const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' };
const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: H });

export async function onRequestGet({ request, env }) {
  const open = milestonesOpen();
  let admin = false;
  if (!open) {
    try { const me = env.DB ? await currentUser(request, env) : null; admin = Boolean(me && me.admin); } catch (e) { admin = false; }
    if (!admin) return out({ open: false });
  }
  try {
    const m = monthWindow(new Date());
    const list = (await getRoobetPlayers(env, m.start, m.end)).filter((p) => p.weighted > 0);
    return out({
      open, preview: !open,
      tiers: CONFIG.milestones,
      players: list.length,
      reached: CONFIG.milestones.map((t) => list.filter((p) => p.weighted >= t.at).length),
      list: list.slice(0, 150).map((p) => ({ name: mask(p.username), v: Math.round(p.weighted), rankImage: p.rankImage })),
    });
  } catch (e) {
    return out({ open, error: 'Milestones are loading, try again in a minute' }, 503);
  }
}
