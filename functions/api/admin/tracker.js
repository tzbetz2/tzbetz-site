// GET /api/admin/tracker -> watch tracker status (tzbetz only). POST -> run a check now (still at most once every ~5 min).
import { json, db, requireAdmin } from '../../../lib/accounts.js';
import { getSetting, tick } from '../../../lib/tracker.js';

async function status(env) {
  const d = await db(env);
  const bot = await getSetting(d, 'twitch_bot');
  const st = await getSetting(d, 'tracker_status');
  const kick = await getSetting(d, 'kick_sub');
  return { connected: Boolean(bot), login: bot ? bot.login : null, kickConnected: Boolean(kick), status: st };
}
export async function onRequestGet({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    return json(await status(env));
  } catch (e) { return json({ error: 'Could not load the tracker' }, 503); }
}
export async function onRequestPost({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    const r = await tick(env);
    return json({ ...(await status(env)), skipped: r.skipped });
  } catch (e) { return json({ error: 'Could not run a check' }, 503); }
}
