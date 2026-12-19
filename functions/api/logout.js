// POST /api/logout -> ends the session on this device.
import { json, logout } from '../../lib/accounts.js';

export async function onRequestPost({ request, env }) {
  try { return json({ ok: true }, 200, { 'Set-Cookie': await logout(request, env) }); }
  catch (e) { return json({ ok: true }); }
}
