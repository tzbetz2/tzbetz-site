// GET /api/me -> who is logged in, their points this month, their screenshot claims, and the tasks they can do.
import { POINTS, json, db, currentUser, monthStats, monthBoard, myClaims, opensLabel } from '../../lib/accounts.js';
import { pointsOpen, pointsStartAt, clipsOpen, clipStartAt, milestonesOpen } from '../../lib/core.js';
import { watchingNow, trackerOn } from '../../lib/tracker.js';
import { myClips } from '../../lib/clips.js';
import { GAMES } from '../../lib/games.js';

export async function onRequestGet({ request, env }) {
  const tasks = POINTS.tasks.map(({ id, platform, label, points }) => ({ id, platform, label, points }));
  const base = { tasks, watch: POINTS.watch, discordWeekly: POINTS.discordWeekly, logins: { kick: Boolean(env.KICK_CLIENT_ID), twitch: Boolean(env.TWITCH_CLIENT_ID), discord: Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) }, open: pointsOpen(), milestonesOpen: milestonesOpen(), opensAt: pointsStartAt().toISOString(), opensLabel: opensLabel(), clipsOpen: clipsOpen(), clipsOpensAt: clipStartAt().toISOString(), games: { maxWin: GAMES.maxWin, minBet: GAMES.minBet }, board: POINTS.board };
  if (!env.DB) return json({ ...base, loggedIn: false, ready: false });
  try {
    const me = await currentUser(request, env);
    if (!me) return json({ ...base, loggedIn: false, ready: true, watching: await trackerOn(env) });
    const [st, board, claims, watching, clips] = await Promise.all([monthStats(env, me.id), monthBoard(env, 1000), myClaims(env, me.id), watchingNow(env, me.id).catch(() => ({ tracker: false, on: {}, live: false })), myClips(env, me.id).catch(() => null)]);
    const i = board.findIndex((r) => r.id === me.id);
    let pending = null;
    if (me.admin) {
      const d = await db(env);
      const r = await d.prepare("SELECT (SELECT COUNT(*) FROM claims WHERE status = 'pending') AS a, (SELECT COUNT(*) FROM clips WHERE status = 'pending') AS b").first();
      pending = { shots: r ? Number(r.a) : 0, clips: r ? Number(r.b) : 0 };
    }
    return json({
      ...base, loggedIn: true, ready: true,
      user: { display: me.display, avatar: me.avatar, admin: me.admin, pending, identities: me.identities.map((x) => ({ provider: x.provider, username: x.username })) },
      month: { points: st.score, balance: st.balance, earned: st.earned, games: st.games, counted: st.counted, cap: st.cap, eligible: st.eligible, need: st.need, rank: i === -1 ? null : i + 1, hidden: me.admin },
      claims, watching, clips,
    });
  } catch (e) {
    return json({ ...base, loggedIn: false, ready: false, error: 'Accounts are updating, try again in a minute' }, 503);
  }
}
