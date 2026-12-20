// GET /api/admin/clips?status=pending|approved|rejected&week=this|last -> clips to review (tzbetz only).
import { json, requireAdmin } from '../../../lib/accounts.js';
import { listClips } from '../../../lib/clips.js';

export async function onRequestGet({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    const q = new URL(request.url).searchParams;
    const status = ['pending', 'approved', 'rejected'].includes(q.get('status')) ? q.get('status') : 'pending';
    return json(await listClips(env, status, q.get('week')));
  } catch (e) { return json({ error: 'Could not load clips' }, 503); }
}
