// POST /api/admin/claims/123 {action: "approve"|"reject", note} -> reviews one screenshot (tzbetz only).
import { json, requireAdmin, reviewClaim } from '../../../../lib/accounts.js';

export async function onRequestPost({ request, env, params }) {
  try {
    const { error } = await requireAdmin(request, env);
    if (error) return error;
    let body = {};
    try { body = await request.json(); } catch (e) {}
    return await reviewClaim(env, params.id, body.action, body.note);
  } catch (e) {
    return json({ error: 'Could not save that, try again' }, 503);
  }
}
