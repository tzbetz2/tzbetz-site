// /api/tick -> runs one watch-time check. Called every 5 minutes by the "tzbetz-timer" Cloudflare Worker.
// Safe to call by anyone: it counts at most once every ~5 minutes and shows nothing private.
import { json } from '../../lib/accounts.js';
import { tick } from '../../lib/tracker.js';

async function run(env) {
  try {
    const r = await tick(env);
    const t = (r.status && r.status.twitch) || {};
    return json({ ok: true, skipped: r.skipped, live: Boolean(t.live) });
  } catch (e) {
    return json({ ok: false }, 503);
  }
}
export const onRequestPost = ({ env }) => run(env);
export const onRequestGet = ({ env }) => run(env);
