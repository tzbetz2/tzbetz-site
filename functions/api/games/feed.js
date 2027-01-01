// GET /api/games/feed -> the last game results for the rolling ticker on the Games tab (public, names masked).
// Only Keno with TZBETZ points shows up (demo games never touch points). Poker stays private to the table.
import { mask } from '../../../lib/core.js';
import { db } from '../../../lib/accounts.js';

export async function onRequestGet({ env }) {
  const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=20, s-maxage=30' };
  try {
    const d = await db(env);
    const rows = (await d.prepare(
      `SELECT p.id, p.amount, p.note, p.created_at, u.display,
        (SELECT COUNT(*) FROM identities i WHERE i.user_id = p.user_id AND i.provider IN ('kick','twitch') AND LOWER(i.username) = 'tzbetz') AS host
       FROM points p JOIN users u ON u.id = p.user_id
       WHERE p.source = 'keno' ORDER BY p.id DESC LIMIT 60`).all()).results || [];
    const list = rows.filter((r) => !Number(r.host)).slice(0, 40).map((r) => {
      const m = /([\d.]+)x\s*$/.exec(String(r.note || ''));
      return { id: Number(r.id), name: mask(r.display), game: 'Keno', net: Number(r.amount), mult: m ? Number(m[1]) : null, at: Number(r.created_at) };
    });
    return new Response(JSON.stringify({ items: list }), { headers: H });
  } catch (e) {
    return new Response(JSON.stringify({ items: [] }), { headers: { ...H, 'Cache-Control': 'no-store' } });
  }
}
