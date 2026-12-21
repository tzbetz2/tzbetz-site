// GET /api/poker/ws (websocket) -> checks who you are, then connects you to the live poker table (tzbetz-poker worker).
import { currentUser } from '../../../lib/accounts.js';

export async function onRequestGet({ request, env }) {
  if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a websocket', { status: 426 });
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return new Response('Wrong site', { status: 403 });
  if (!env.POKER) return new Response('Poker is not set up yet', { status: 503 });
  let user = null;
  try {
    if (env.DB) { const me = await currentUser(request, env); if (me) user = { uid: me.id, name: me.display, avatar: me.avatar, admin: Boolean(me.admin) }; }
  } catch (e) {}
  const headers = new Headers();
  headers.set('Upgrade', 'websocket');
  headers.set('x-tz-user', JSON.stringify(user));
  const stub = env.POKER.get(env.POKER.idFromName('main'));
  try { return await stub.fetch(new Request('https://poker.internal/ws', { headers })); }
  catch (e) { return new Response('Poker table error: ' + String((e && e.message) || e).slice(0, 200), { status: 502 }); }
}
