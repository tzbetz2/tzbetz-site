// GET /api/admin/claims?status=pending|approved|rejected -> screenshots to review (tzbetz only).
import { json, requireAdmin, listClaims } from '../../../lib/accounts.js';

export async function onRequestGet({ request, env }) {
  try {
    const { error } = await requireAdmin(request, env);
    if (error) return error;
    const status = new URL(request.url).searchParams.get('status') || 'pending';
    return json(await listClaims(env, status));
  } catch (e) {
    return json({ error: 'Could not load screenshots, try again in a minute' }, 503);
  }
}
