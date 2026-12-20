// POST /api/games/keno {bet, risk, picks} -> draws 10 numbers on the server and pays out in TZBETZ points.
import { playKeno } from '../../../lib/games.js';
import { json } from '../../../lib/accounts.js';

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: 'Points are not connected yet' }, 503);
  try { return await playKeno(request, env); } catch (e) { return json({ error: 'Something went wrong, try again' }, 500); }
}
