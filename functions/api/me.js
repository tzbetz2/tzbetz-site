// GET /api/me -> who is logged in, their points this month, their screenshot claims, and the tasks they can do.
import { POINTS, json, db, currentUser, monthPoints, monthBoard, myClaims, opensLabel } from '../../lib/accounts.js';
import { pointsOpen, pointsStartAt } from '../../lib/core.js';
import { watchingNow, trackerOn } from '../../lib/tracker.js';

export async function onRequestGet({ request, env }) {
  const tasks = POINTS.tasks.map(({ id, platform, label, points }) => ({ id, platform, label, points }));
  const base = { tasks, watch: POINTS.watch, logins: { kick: Boolean(env.KICK_CLIENT_ID), twitch: Boolean(env.TWITCH_CLIENT_ID) }, open: pointsOpen(), opensAt: pointsStartAt().toISOString(), opensLabel: opensLabel() };
  if (!env.DB) return json({ ...base, loggedIn: false, ready: false });
  try {
    const me = await currentUser(request, env);
    if (!me) return json({ ...base, loggedIn: false, ready: true, watching: { tracker: await trackerOn(env), live: false } });
    const [points, board, claims, watching] = await Promise.all([monthPoints(env, me.id), monthBoard(env, 1000), myClaims(env, me.id), watchingNow(env, me.id).catch(() => ({ tracker: false, live: false }))]);
    const i = board.findIndex((r) => r.id === me.id);
    let pending = null;
    if (me.admin) { const d = await db(env); const r = await d.prepare("SELECT COUNT(*) AS n FROM claims WHERE status = 'pending'").first(); pending = r ? Number(r.n) : 0; }
    return json({
      ...base, loggedIn: true, ready: true,
      user: { display: me.display, avatar: me.avatar, admin: me.admin, pending, identities: me.identities.map((x) => ({ provider: x.provider, username: x.username })) },
      month: { points, rank: i === -1 ? null : i + 1, hidden: me.admin },
      claims, watching,
    });
  } catch (e) {
    return json({ ...base, loggedIn: false, ready: false, error: 'Accounts are updating, try again in a minute' }, 503);
  }
}
