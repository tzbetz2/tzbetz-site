// GET /api/admin/image/123 -> the screenshot itself (tzbetz only, never public).
import { requireAdmin, claimImage } from '../../../../lib/accounts.js';

export async function onRequestGet({ request, env, params }) {
  try {
    const { error } = await requireAdmin(request, env);
    if (error) return error;
    const img = await claimImage(env, params.id);
    if (!img) return new Response('Not found', { status: 404 });
    return new Response(img.bytes, { headers: { 'Content-Type': img.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  } catch (e) {
    return new Response('Error', { status: 503 });
  }
}
