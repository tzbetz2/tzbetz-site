// GET /api/admin/points?q=name -> find viewers; POST {user, amount, note} -> add or remove points by hand (tzbetz only).
import { json, requireAdmin, findUsers, adjustPoints } from '../../../lib/accounts.js';

export async function onRequestGet({ request, env }) {
  try {
    const { error } = await requireAdmin(request, env);
    if (error) return error;
    return json({ users: await findUsers(env, new URL(request.url).searchParams.get('q')) });
  } catch (e) { return json({ error: 'Could not search right now' }, 503); }
}

export async function onRequestPost({ request, env }) {
  try {
    const { error } = await requireAdmin(request, env);
    if (error) return error;
    let body = {};
    try { body = await request.json(); } catch (e) {}
    return await adjustPoints(env, body.user, body.amount, body.note);
  } catch (e) { return json({ error: 'Could not save that, try again' }, 503); }
}
