// GET /api/admin/streamgames -> the stream-games list and settings (tzbetz only). POST -> change settings / pick / remove / clear.
import { json, db, requireAdmin } from '../../../lib/accounts.js';
import { sgConfig, sgSetConfig } from '../../../lib/streamgames.js';

async function state(d) {
  const cfg = await sgConfig(d);
  const rows = (await d.prepare('SELECT rowid AS id, platform, username, entry, at, picked FROM sg_entries ORDER BY at DESC LIMIT 3000').all()).results || [];
  return { cfg, entries: rows.map((r) => ({ id: Number(r.id), platform: r.platform, name: r.username, entry: r.entry, at: Number(r.at), picked: Number(r.picked) === 1 })) };
}
const H = { 'Cache-Control': 'no-store' };
export async function onRequestGet({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    return new Response(JSON.stringify(await state(await db(env))), { headers: { ...H, 'Content-Type': 'application/json; charset=utf-8' } });
  } catch (e) { return json({ error: 'Could not load stream games' }, 503); }
}
export async function onRequestPost({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    let b; try { b = await request.json(); } catch (e) { return json({ error: 'Bad request' }, 400); }
    const d = await db(env);
    const cfg = await sgConfig(d);
    let picked = null;
    switch (String(b.action)) {
      case 'command': {
        let c = String(b.command || '').trim(); if (c && c[0] !== '!') c = '!' + c;
        if (!/^![a-z0-9_]{1,20}$/i.test(c)) return json({ error: 'Use a command like !slot (letters, numbers, underscore, up to 20)' }, 400);
        await sgSetConfig(d, { ...cfg, command: c }); break;
      }
      case 'cooldown': {
        const n = Number(b.seconds);
        if (!Number.isInteger(n) || n < 0 || n > 3600) return json({ error: 'Type a whole number of seconds from 0 to 3600' }, 400);
        await sgSetConfig(d, { ...cfg, cooldown: n }); break;
      }
      case 'open': await sgSetConfig(d, { ...cfg, open: b.open === true }); break;
      case 'remove': await d.prepare('DELETE FROM sg_entries WHERE rowid = ?').bind(Number(b.id) || 0).run(); break;
      case 'removeSlot': await d.prepare('DELETE FROM sg_entries WHERE LOWER(entry) = ?').bind(String(b.entry || '').toLowerCase()).run(); break;
      case 'clear': await d.prepare('DELETE FROM sg_entries').run(); break;
      case 'resetPicks': await d.prepare('UPDATE sg_entries SET picked = 0').run(); break;
      case 'pick': {
        // A random viewer who hasn't been picked yet (so a slot named by many people is more likely, like a raffle).
        const r = await d.prepare('SELECT rowid AS id, platform, username, entry FROM sg_entries WHERE picked = 0 ORDER BY RANDOM() LIMIT 1').first();
        if (r) { await d.prepare('UPDATE sg_entries SET picked = 1 WHERE rowid = ?').bind(r.id).run(); picked = { id: Number(r.id), platform: r.platform, name: r.username, entry: r.entry }; }
        break;
      }
      default: return json({ error: 'Unknown action' }, 400);
    }
    return new Response(JSON.stringify({ ...(await state(d)), picked }), { headers: { ...H, 'Content-Type': 'application/json; charset=utf-8' } });
  } catch (e) { return json({ error: 'Could not save that' }, 503); }
}
