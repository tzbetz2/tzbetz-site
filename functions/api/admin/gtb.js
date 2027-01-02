// GET /api/admin/gtb -> the bonus list for "Guess the balance" (tzbetz only). POST -> add / update / remove / clear.
// Everything here is typed in by the host: slot, who called it, bet size and payout.
import { json, db, requireAdmin } from '../../../lib/accounts.js';
import { gtbConfig, gtbSetConfig } from '../../../lib/streamgames.js';

const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 1e9 ? Math.round(n * 100) / 100 : undefined; };
const plat = (v) => (v === 'twitch' ? 'twitch' : v === 'kick' ? 'kick' : '');

async function guessState(d) {
  const cfg = await gtbConfig(d);
  const g = (await d.prepare('SELECT rowid AS id, platform, username, amount, at FROM gtb_guesses ORDER BY at DESC LIMIT 1000').all()).results || [];
  return { cfg, guesses: g.map((r) => ({ id: Number(r.id), platform: r.platform, name: r.username, amount: Number(r.amount), at: Number(r.at) })) };
}
async function state(d) {
  const rows = (await d.prepare('SELECT id, slot, username, platform, bet, payout FROM gtb_bonuses ORDER BY id ASC LIMIT 500').all()).results || [];
  return { ...(await guessState(d)), bonuses: rows.map((r) => ({ id: Number(r.id), slot: r.slot, name: r.username, platform: r.platform, bet: r.bet == null ? null : Number(r.bet), payout: r.payout == null ? null : Number(r.payout) })) };
}
export async function onRequestGet({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    const d = await db(env);
    const light = new URL(request.url).searchParams.get('g') === '1'; // only the chat guesses, for the 4 second refresh
    return new Response(JSON.stringify(light ? await guessState(d) : await state(d)), { headers: H });
  } catch (e) { return json({ error: 'Could not load the bonus list' }, 503); }
}
export async function onRequestPost({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    let b; try { b = await request.json(); } catch (e) { return json({ error: 'Bad request' }, 400); }
    const d = await db(env);
    let added = null, reveal = null;
    switch (String(b.action)) {
      case 'add': {
        const bet = num(b.bet), payout = num(b.payout);
        if (bet === undefined || payout === undefined) return json({ error: 'Bet and payout must be numbers' }, 400);
        const n = await d.prepare('SELECT COUNT(*) AS n FROM gtb_bonuses').first();
        if (n && Number(n.n) >= 500) return json({ error: 'That is plenty of bonuses. Clear the list first.' }, 400);
        const r = await d.prepare('INSERT INTO gtb_bonuses (slot, username, platform, bet, payout, at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(txt(b.slot, 60), txt(b.name, 40), plat(b.platform), bet, payout, Date.now()).run();
        added = r && r.meta ? Number(r.meta.last_row_id) : null;
        break;
      }
      case 'update': {
        const id = Number(b.id) || 0, f = String(b.field);
        if (f === 'slot') await d.prepare('UPDATE gtb_bonuses SET slot = ? WHERE id = ?').bind(txt(b.value, 60), id).run();
        else if (f === 'name') await d.prepare('UPDATE gtb_bonuses SET username = ? WHERE id = ?').bind(txt(b.value, 40), id).run();
        else if (f === 'platform') await d.prepare('UPDATE gtb_bonuses SET platform = ? WHERE id = ?').bind(plat(b.value), id).run();
        else if (f === 'bet' || f === 'payout') {
          const v = num(b.value); if (v === undefined) return json({ error: 'Type a number like 2.5 or 1200' }, 400);
          await d.prepare('UPDATE gtb_bonuses SET ' + f + ' = ? WHERE id = ?').bind(v, id).run();
        } else return json({ error: 'Unknown field' }, 400);
        break;
      }
      case 'gopen': { const c = await gtbConfig(d); c.open = b.open === true; await gtbSetConfig(d, c); break; }
      case 'gcooldown': {
        const n = Number(b.seconds);
        if (!Number.isInteger(n) || n < 0 || n > 3600) return json({ error: 'Type a whole number of seconds from 0 to 3600' }, 400);
        const c = await gtbConfig(d); c.cooldown = n; await gtbSetConfig(d, c); break;
      }
      case 'gremove': await d.prepare('DELETE FROM gtb_guesses WHERE rowid = ?').bind(Number(b.id) || 0).run(); break;
      case 'gclear': await d.prepare('DELETE FROM gtb_guesses').run(); break;
      case 'reveal': {
        // closest guess to the final balance wins; a tie goes to whoever guessed first. Guesses close automatically.
        let final = Number(b.final);
        if (!Number.isFinite(final) || final < 0) { const r = await d.prepare('SELECT COALESCE(SUM(payout), 0) AS t FROM gtb_bonuses').first(); final = Number(r && r.t) || 0; }
        final = Math.round(final * 100) / 100;
        const c = await gtbConfig(d); if (c.open) { c.open = false; await gtbSetConfig(d, c); }
        const g = (await d.prepare('SELECT platform, username, amount, at FROM gtb_guesses').all()).results || [];
        const ranked = g.map((r) => ({ name: r.username, platform: r.platform, amount: Number(r.amount), at: Number(r.at), diff: Math.round(Math.abs(Number(r.amount) - final) * 100) / 100 }))
          .sort((x, y) => x.diff - y.diff || x.at - y.at);
        reveal = { final, total: ranked.length, top: ranked.slice(0, 3).map(({ name, platform, amount, diff }) => ({ name, platform, amount, diff })) };
        break;
      }
      case 'remove': await d.prepare('DELETE FROM gtb_bonuses WHERE id = ?').bind(Number(b.id) || 0).run(); break;
      case 'clear': await d.prepare('DELETE FROM gtb_bonuses').run(); break;
      default: return json({ error: 'Unknown action' }, 400);
    }
    return new Response(JSON.stringify({ ...(await state(d)), added, reveal }), { headers: H });
  } catch (e) { return json({ error: 'Could not save that' }, 503); }
}
