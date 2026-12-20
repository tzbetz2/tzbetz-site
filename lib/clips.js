// TZBETZ clipping board: clippers submit their X clip links, tzbetz approves them and types in the stats,
// the board ranks each clipper's best 3 clips per week (Monday to Monday, Vancouver time).
import { CONFIG, clipWeek, clipWeekById, clipPoints, clipsOpen, clipStartAt } from './core.js';
import { json, db, POINTS } from './accounts.js';

export const CLIPS = { maxPerWeek: 10, maxPending: 15 };

// x.com/<handle>/status/<id> (also twitter.com, mobile.x.com, links with ?s=20 etc.)
export function parseClipUrl(raw) {
  const m = String(raw || '').trim().match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{5,25})/i);
  if (!m) return null;
  return { handle: m[1], tweetId: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` };
}

export const score = (c) => clipPoints({ views: c.views, likes: c.likes, replies: c.replies, reposts: c.reposts });

export async function submitClip(request, env, user) {
  if (!clipsOpen() && !user.admin) return json({ error: 'Clip submissions open ' + new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', month: 'short', day: 'numeric' }).format(clipStartAt()) }, 403);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const c = parseClipUrl(body.url);
  if (!c) return json({ error: 'Paste the link to your clip on X. It looks like x.com/yourname/status/123…' }, 400);
  const d = await db(env);
  const now = Date.now();
  const week = clipWeek(new Date(now));
  // Each site account is tied to one X account, and each X account to one site account (stops people claiming other people's clips).
  const mine = await d.prepare('SELECT handle FROM x_handles WHERE user_id = ?').bind(user.id).first();
  if (mine && mine.handle.toLowerCase() !== c.handle.toLowerCase()) return json({ error: `Clips have to be posted from your X account @${mine.handle}. Ask tzbetz if you changed accounts.` }, 400);
  if (!mine) {
    const taken = await d.prepare('SELECT user_id FROM x_handles WHERE LOWER(handle) = LOWER(?)').bind(c.handle).first();
    if (taken) return json({ error: `@${c.handle} is already linked to another tzbetz.net account.` }, 409);
  }
  const dup = await d.prepare('SELECT id FROM clips WHERE tweet_id = ?').bind(c.tweetId).first();
  if (dup) return json({ error: 'That clip was already sent.' }, 409);
  const wk = await d.prepare("SELECT COUNT(*) AS n FROM clips WHERE user_id = ? AND week = ? AND status != 'rejected'").bind(user.id, week.id).first();
  if (wk && wk.n >= CLIPS.maxPerWeek) return json({ error: `That's the limit of ${CLIPS.maxPerWeek} clips this week. Your best 3 count.` }, 429);
  const pend = await d.prepare("SELECT COUNT(*) AS n FROM clips WHERE user_id = ? AND status = 'pending'").bind(user.id).first();
  if (pend && pend.n >= CLIPS.maxPending) return json({ error: 'You have a lot waiting for review already, hang tight.' }, 429);
  const stmts = [];
  if (!mine) stmts.push(d.prepare('INSERT INTO x_handles (user_id, handle, created_at) VALUES (?, ?, ?)').bind(user.id, c.handle, now));
  stmts.push(d.prepare("INSERT INTO clips (user_id, tweet_id, url, handle, week, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)").bind(user.id, c.tweetId, c.url, c.handle, week.id, now));
  try { await d.batch(stmts); } catch (e) { return json({ error: 'That clip was already sent.' }, 409); }
  return json({ ok: true, week: week.label });
}

export async function myClips(env, userId) {
  const d = await db(env);
  const week = clipWeek();
  const h = await d.prepare('SELECT handle FROM x_handles WHERE user_id = ?').bind(userId).first();
  const rows = (await d.prepare('SELECT id, url, handle, status, views, likes, replies, reposts, note, created_at FROM clips WHERE user_id = ? AND week = ? ORDER BY created_at DESC').bind(userId, week.id).all()).results || [];
  return { handle: h ? h.handle : null, week: week.label, clips: rows.map((r) => ({ ...r, points: r.status === 'approved' ? score(r) : 0 })) };
}

// Board for one week: approved clips, each clipper's best 3 add up.
export async function clipBoard(env, weekId, limit = CONFIG.clipperPrizes.length) {
  const d = await db(env);
  const marks = POINTS.admins.map(() => '?').join(', ');
  // The host's own clips never show on the board (same as the points board).
  const rows = (await d.prepare(`SELECT c.user_id, c.handle, c.views, c.likes, c.replies, c.reposts, c.created_at, x.handle AS xh FROM clips c LEFT JOIN x_handles x ON x.user_id = c.user_id WHERE c.week = ? AND c.status = 'approved' AND c.user_id NOT IN (SELECT user_id FROM identities WHERE provider IN ('kick', 'twitch') AND LOWER(username) IN (${marks}))`).bind(weekId, ...POINTS.admins).all()).results || [];
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.user_id)) by.set(r.user_id, { id: r.user_id, name: '@' + (r.xh || r.handle), scores: [], first: r.created_at });
    const e = by.get(r.user_id);
    e.scores.push(score(r)); e.first = Math.min(e.first, r.created_at);
  }
  return [...by.values()]
    .map((e) => ({ id: e.id, name: e.name, clips: e.scores.length, points: e.scores.sort((a, b) => b - a).slice(0, CONFIG.clipBestOf).reduce((s, v) => s + v, 0), first: e.first }))
    .sort((a, b) => b.points - a.points || a.first - b.first)
    .slice(0, limit);
}

// ---------- admin ----------
export async function listClips(env, status, which) {
  const d = await db(env);
  const cur = clipWeek();
  const week = which === 'last' ? clipWeek(new Date(cur.start.getTime() - 3600000)) : cur;
  const counts = {};
  ((await d.prepare('SELECT status, COUNT(*) AS n FROM clips GROUP BY status').all()).results || []).forEach((r) => { counts[r.status] = Number(r.n); });
  const q = status === 'pending'
    ? d.prepare("SELECT c.*, u.display FROM clips c JOIN users u ON u.id = c.user_id WHERE c.status = 'pending' ORDER BY c.created_at ASC LIMIT 100")
    : d.prepare('SELECT c.*, u.display FROM clips c JOIN users u ON u.id = c.user_id WHERE c.status = ? AND c.week = ? ORDER BY c.created_at ASC LIMIT 300').bind(status, week.id);
  const rows = (await q.all()).results || [];
  const ids = [...new Set(rows.map((r) => r.user_id))];
  const idents = {};
  for (const id of ids) idents[id] = (await d.prepare('SELECT provider, username FROM identities WHERE user_id = ?').bind(id).all()).results || [];
  const weekLabel = (id) => clipWeekById(id).label;
  return {
    counts, week: { id: week.id, label: week.label, which: which === 'last' ? 'last' : 'this' },
    clips: rows.map((r) => ({ id: r.id, url: r.url, handle: r.handle, status: r.status, week: weekLabel(r.week), views: r.views, likes: r.likes, replies: r.replies, reposts: r.reposts, points: score(r), note: r.note, display: r.display, identities: idents[r.user_id] || [], created_at: r.created_at, stats_at: r.stats_at })),
    board: status === 'pending' ? null : (await clipBoard(env, week.id)).map((b, i) => ({ ...b, prize: CONFIG.clipperPrizes[i] })),
  };
}

const n = (v) => Math.max(0, Math.min(1e9, Math.floor(Number(String(v ?? '').replace(/[, ]/g, '')) || 0)));
export async function reviewClip(env, id, body) {
  const d = await db(env);
  const now = Date.now();
  const clip = await d.prepare('SELECT * FROM clips WHERE id = ?').bind(id).first();
  if (!clip) return json({ error: 'That clip is gone' }, 404);
  if (body.action === 'approve' || body.action === 'reject') {
    if (clip.status !== 'pending') return json({ error: 'Already reviewed' }, 409);
    await d.prepare('UPDATE clips SET status = ?, note = ?, reviewed_at = ? WHERE id = ? AND status = \'pending\'')
      .bind(body.action === 'approve' ? 'approved' : 'rejected', String(body.note || '').slice(0, 140) || null, now, id).run();
    return json({ ok: true });
  }
  if (body.action === 'stats') {
    if (clip.status !== 'approved') return json({ error: 'Approve the clip first' }, 409);
    const v = { views: n(body.views), likes: n(body.likes), replies: n(body.replies), reposts: n(body.reposts) };
    await d.prepare('UPDATE clips SET views = ?, likes = ?, replies = ?, reposts = ?, stats_at = ? WHERE id = ?').bind(v.views, v.likes, v.replies, v.reposts, now, id).run();
    return json({ ok: true, points: score(v) });
  }
  if (body.action === 'unlink') { // let a clipper change X accounts
    await d.prepare('DELETE FROM x_handles WHERE user_id = ?').bind(clip.user_id).run();
    return json({ ok: true });
  }
  return json({ error: 'Unknown action' }, 400);
}
