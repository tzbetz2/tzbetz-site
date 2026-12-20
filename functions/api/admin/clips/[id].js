// POST /api/admin/clips/12 {action: "approve"|"reject"|"stats"|"unlink", note, views, likes, replies, reposts} (tzbetz only).
import { json, requireAdmin } from '../../../../lib/accounts.js';
import { reviewClip } from '../../../../lib/clips.js';

export async function onRequestPost({ request, env, params }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    let body = {};
    try { body = await request.json(); } catch (e) {}
    return await reviewClip(env, params.id, body);
  } catch (e) { return json({ error: 'Could not save that' }, 503); }
}
