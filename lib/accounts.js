// TZBETZ accounts: Kick / Twitch logins, sessions, points and screenshot claims, stored in Cloudflare D1 (binding: DB).
// Secrets (KICK_CLIENT_SECRET, TWITCH_CLIENT_SECRET) come from Cloudflare settings, never from this file.
import { CONFIG, monthWindow, pointsOpen, pointsStartAt } from './core.js';

// ---------- settings you can change ----------
export const POINTS = {
  admins: ['tzbetz'], // Kick or Twitch usernames that can open the approve page
  // Social tasks: one claim per task per post link. Points are given when a claim is approved.
  tasks: [
    { id: 'x_engage', platform: 'X', label: 'Like + comment on a TZBETZ post on X', points: 100, domains: ['x.com', 'twitter.com'] },
    { id: 'x_repost', platform: 'X', label: 'Repost a TZBETZ post on X', points: 50, domains: ['x.com', 'twitter.com'] },
    { id: 'ig_engage', platform: 'Instagram', label: 'Like + comment on a TZBETZ Instagram post', points: 150, domains: ['instagram.com'] },
    { id: 'ig_share', platform: 'Instagram', label: 'Share a TZBETZ post to your Instagram story', points: 50, domains: ['instagram.com'] },
    { id: 'yt_engage', platform: 'YouTube', label: 'Like + comment on a TZBETZ YouTube video', points: 150, domains: ['youtube.com', 'youtu.be'] },
    { id: 'yt_share', platform: 'YouTube', label: 'Share a TZBETZ YouTube video', points: 50, domains: ['youtube.com', 'youtu.be'] },
  ],
  watch: [{ minutes: 30, points: 75 }, { minutes: 90, points: 150 }], // per stream, counted by the watch tracker
  // Weekly Discord bonus: tzbetz gives these with "Give points" after Arcane posts its Weekly XP Highlights.
  // Fair board rules: points from games (Keno, later Poker) only count up to gamesCapPct% of what you EARNED this month
  // (watch time, tasks, Discord, approved screenshots). Game losses always count. To win a board prize you need prizeMinEarned earned points.
  board: { gamesCapPct: 50, prizeMinEarned: 1500 },
  discordWeekly: [{ place: '#1', points: 250 }, { place: '#2', points: 200 }, { place: '#3', points: 150 }, { place: '#4–#5', points: 100 }, { place: '#6–#10', points: 50 }],
  maxClaimsPerDay: 10,
  maxPending: 20,
  maxImageBytes: 1800000,
};

const DAY = 86400000;
const SESSION_DAYS = 30;
const COOKIE = 'tz_s';

// ---------- database setup (runs once per server instance; safe to repeat) ----------
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, display TEXT, avatar TEXT, created_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS identities (provider TEXT NOT NULL, provider_id TEXT NOT NULL, username TEXT, avatar TEXT, user_id TEXT NOT NULL, created_at INTEGER, PRIMARY KEY (provider, provider_id))',
  'CREATE INDEX IF NOT EXISTS idx_identities_user ON identities (user_id)',
  'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, provider TEXT, verifier TEXT, link_user TEXT, back TEXT, created_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS points (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, amount INTEGER NOT NULL, source TEXT, note TEXT, ref TEXT, created_at INTEGER)',
  'CREATE INDEX IF NOT EXISTS idx_points_user_time ON points (user_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_points_time ON points (created_at)',
  'CREATE TABLE IF NOT EXISTS claims (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, task TEXT, post_url TEXT, handle TEXT, image BLOB, image_type TEXT, status TEXT, points INTEGER, note TEXT, created_at INTEGER, reviewed_at INTEGER)',
  'CREATE INDEX IF NOT EXISTS idx_claims_status ON claims (status, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_claims_user ON claims (user_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_points_ref ON points (ref)',
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)',
  'CREATE TABLE IF NOT EXISTS watch (stream_id TEXT NOT NULL, provider TEXT NOT NULL, provider_id TEXT NOT NULL, username TEXT, ticks INTEGER, first_tick INTEGER, last_tick INTEGER, PRIMARY KEY (stream_id, provider, provider_id))',
  'CREATE INDEX IF NOT EXISTS idx_watch_time ON watch (last_tick)',
  'CREATE TABLE IF NOT EXISTS kick_seen (provider_id TEXT PRIMARY KEY, username TEXT, last_msg INTEGER)',
  'CREATE TABLE IF NOT EXISTS sg_entries (platform TEXT NOT NULL, provider_id TEXT NOT NULL, username TEXT, entry TEXT, at INTEGER, picked INTEGER DEFAULT 0, PRIMARY KEY (platform, provider_id))',
  'CREATE TABLE IF NOT EXISTS gtb_guesses (platform TEXT NOT NULL, provider_id TEXT NOT NULL, username TEXT, amount REAL, at INTEGER, PRIMARY KEY (platform, provider_id))',
  'CREATE TABLE IF NOT EXISTS gtb_bonuses (id INTEGER PRIMARY KEY AUTOINCREMENT, slot TEXT, username TEXT, platform TEXT, bet REAL, payout REAL, at INTEGER)',
  'CREATE TABLE IF NOT EXISTS twitch_seen (provider_id TEXT PRIMARY KEY, username TEXT, last_msg INTEGER)',
  'CREATE TABLE IF NOT EXISTS clips (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, tweet_id TEXT NOT NULL, url TEXT, handle TEXT, week TEXT, status TEXT, views INTEGER DEFAULT 0, likes INTEGER DEFAULT 0, replies INTEGER DEFAULT 0, reposts INTEGER DEFAULT 0, note TEXT, created_at INTEGER, reviewed_at INTEGER, stats_at INTEGER)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_clips_tweet ON clips (tweet_id)',
  'CREATE INDEX IF NOT EXISTS idx_clips_week ON clips (week, status)',
  'CREATE INDEX IF NOT EXISTS idx_clips_user ON clips (user_id, created_at)',
  'CREATE TABLE IF NOT EXISTS x_handles (user_id TEXT PRIMARY KEY, handle TEXT NOT NULL, created_at INTEGER)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_x_handle ON x_handles (handle)',
];
let ready = null;
export function db(env) {
  if (!env.DB) throw new Error('The points database is not connected yet (DB missing in Cloudflare settings)');
  if (!ready) ready = env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q))).catch((e) => { ready = null; throw e; });
  return ready.then(() => env.DB);
}

// ---------- small helpers ----------
export const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
});
export function randomId(bytes = 24) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256b64url(text) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...h)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function cookies(request) {
  const out = {};
  (request.headers.get('Cookie') || '').split(';').forEach((c) => {
    const i = c.indexOf('=');
    if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return out;
}
const secure = (request) => new URL(request.url).protocol === 'https:' ? '; Secure' : '';
const sessionCookie = (request, id, maxAge) => `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(request)}`;

// ---------- sessions ----------
export async function currentUser(request, env) {
  const sid = cookies(request)[COOKIE];
  if (!sid) return null;
  const d = await db(env);
  const row = await d.prepare('SELECT u.id, u.display, u.avatar FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?').bind(sid, Date.now()).first();
  if (!row) return null;
  const ids = (await d.prepare('SELECT provider, username, avatar FROM identities WHERE user_id = ? ORDER BY created_at').bind(row.id).all()).results || [];
  const admin = ids.some((i) => ADMIN_PROVIDERS.includes(i.provider) && POINTS.admins.includes(String(i.username || '').toLowerCase()));
  return { ...row, identities: ids, admin, sid };
}

export async function logout(request, env) {
  const sid = cookies(request)[COOKIE];
  if (sid) { const d = await db(env); await d.prepare('DELETE FROM sessions WHERE id = ?').bind(sid).run(); }
  return sessionCookie(request, '', 0);
}

// ---------- Kick / Twitch login ----------
const PROVIDERS = {
  kick: {
    authorize: 'https://id.kick.com/oauth/authorize',
    token: 'https://id.kick.com/oauth/token',
    scope: 'user:read',
    pkce: true,
    id: (env) => env.KICK_CLIENT_ID, secret: (env) => env.KICK_CLIENT_SECRET,
    async profile(accessToken) {
      const r = await fetch('https://api.kick.com/public/v1/users', { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
      if (!r.ok) throw new Error('Kick profile ' + r.status);
      const j = await r.json();
      const u = Array.isArray(j.data) ? j.data[0] : j.data;
      if (!u || u.user_id == null) throw new Error('Kick gave no user');
      return { id: String(u.user_id), username: String(u.name || ''), avatar: u.profile_picture || null };
    },
  },
  twitch: {
    authorize: 'https://id.twitch.tv/oauth2/authorize',
    token: 'https://id.twitch.tv/oauth2/token',
    scope: '',
    pkce: false,
    id: (env) => env.TWITCH_CLIENT_ID, secret: (env) => env.TWITCH_CLIENT_SECRET,
    async profile(accessToken, env) {
      const r = await fetch('https://api.twitch.tv/helix/users', { headers: { Authorization: `Bearer ${accessToken}`, 'Client-Id': env.TWITCH_CLIENT_ID } });
      if (!r.ok) throw new Error('Twitch profile ' + r.status);
      const u = ((await r.json()).data || [])[0];
      if (!u) throw new Error('Twitch gave no user');
      return { id: String(u.id), username: String(u.login || u.display_name || ''), avatar: u.profile_image_url || null };
    },
  },
  discord: {
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    scope: 'identify',
    pkce: false,
    id: (env) => env.DISCORD_CLIENT_ID, secret: (env) => env.DISCORD_CLIENT_SECRET,
    async profile(accessToken) {
      const r = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!r.ok) throw new Error('Discord profile ' + r.status);
      const u = await r.json();
      if (!u || !u.id) throw new Error('Discord gave no user');
      const avatar = u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null;
      return { id: String(u.id), username: String(u.username || u.global_name || ''), avatar };
    },
  },
};
export const providerNames = Object.keys(PROVIDERS);
// Only these logins can make someone the host (tzbetz owns these names). Discord names can be picked by anyone.
export const ADMIN_PROVIDERS = ['kick', 'twitch'];
const callbackUrl = (request, provider) => `${new URL(request.url).origin}/api/auth/${provider}/callback`;

// bot = true: tzbetz connects the watch-time tracker (Twitch only). It asks Twitch for permission to see who is in chat.
const BOT_SCOPE = 'moderator:read:chatters user:read:chat user:bot channel:bot'; // chatters list + reading chat messages (for the "chat every 15 min" rule)
const toApprove = (msg) => new Response(null, { status: 302, headers: { Location: `/approve?tracker=${encodeURIComponent(msg)}`, 'Cache-Control': 'no-store' } });

export async function startLogin(request, env, provider, { bot = false } = {}) {
  const p = PROVIDERS[provider];
  if (!p || !p.id(env) || !p.secret(env)) return new Response('Login is not set up yet', { status: 503 });
  const d = await db(env);
  const me = await currentUser(request, env);
  if (bot && (provider !== 'twitch' || !me || !me.admin)) return toApprove('admin');
  const state = randomId(18);
  const verifier = p.pkce ? randomId(48) : null;
  await d.prepare('DELETE FROM oauth_states WHERE created_at < ?').bind(Date.now() - 15 * 60000).run();
  await d.prepare('INSERT INTO oauth_states (state, provider, verifier, link_user, back, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(state, provider, verifier, me && !bot ? me.id : null, bot ? '__bot' : (['clip', 'games'].includes(new URL(request.url).searchParams.get('tab')) ? new URL(request.url).searchParams.get('tab') : 'sup'), Date.now()).run();
  const q = new URLSearchParams({ response_type: 'code', client_id: p.id(env), redirect_uri: callbackUrl(request, provider), scope: bot ? BOT_SCOPE : p.scope, state });
  if (bot) q.set('force_verify', 'true');
  if (p.pkce) { q.set('code_challenge', await sha256b64url(verifier)); q.set('code_challenge_method', 'S256'); }
  return new Response(null, {
    status: 302,
    headers: { Location: `${p.authorize}?${q}`, 'Set-Cookie': `tz_o=${state}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=900${secure(request)}`, 'Cache-Control': 'no-store' },
  });
}

const back = (request, msg, tab = 'sup') => new Response(null, { status: 302, headers: { Location: `/?tab=${['clip', 'games'].includes(tab) ? tab : 'sup'}&login=${encodeURIComponent(msg)}#boards`, 'Cache-Control': 'no-store' } });

export async function finishLogin(request, env, provider) {
  const p = PROVIDERS[provider];
  if (!p) return back(request, 'error');
  const url = new URL(request.url);
  const code = url.searchParams.get('code'), state = url.searchParams.get('state');
  if (url.searchParams.get('error') || !code || !state) return back(request, 'cancelled');
  if (cookies(request).tz_o !== state) return back(request, 'expired');
  const d = await db(env);
  const st = await d.prepare('SELECT * FROM oauth_states WHERE state = ? AND provider = ?').bind(state, provider).first();
  await d.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();
  if (!st || Date.now() - st.created_at > 15 * 60000) return back(request, 'expired');

  const bot = st.back === '__bot';
  let profile, tok;
  try {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: p.id(env), client_secret: p.secret(env), redirect_uri: callbackUrl(request, provider) });
    if (p.pkce) body.set('code_verifier', st.verifier);
    const tr = await fetch(p.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body });
    if (!tr.ok) throw new Error('token ' + tr.status);
    tok = await tr.json();
    profile = await p.profile(tok.access_token, env);
  } catch (e) {
    return bot ? toApprove('error') : back(request, 'error', st.back);
  }

  if (bot) {
    // Only the channel owner's Twitch account can power the tracker. The tokens stay in the database, never on a page.
    if (profile.username.toLowerCase() !== CONFIG.twitchChannel.toLowerCase()) return toApprove('wrong');
    if (!tok.refresh_token) return toApprove('error');
    await d.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind('twitch_bot', JSON.stringify({
      access: tok.access_token, refresh: tok.refresh_token, expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000, broadcaster_id: profile.id, login: profile.username,
    })).run();
    const res = toApprove('ok');
    res.headers.append('Set-Cookie', `tz_o=; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure(request)}`);
    return res;
  }

  const now = Date.now();
  const existing = await d.prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_id = ?').bind(provider, profile.id).first();
  let userId = st.link_user || (existing && existing.user_id);
  if (!userId) {
    userId = randomId(12);
    await d.prepare('INSERT INTO users (id, display, avatar, created_at) VALUES (?, ?, ?, ?)').bind(userId, profile.username, profile.avatar, now).run();
  }
  if (existing && existing.user_id !== userId) {
    // They proved they own both accounts: fold the other site account into this one.
    const old = existing.user_id;
    await d.batch([
      d.prepare('UPDATE identities SET user_id = ? WHERE user_id = ?').bind(userId, old),
      d.prepare('UPDATE points SET user_id = ? WHERE user_id = ?').bind(userId, old),
      d.prepare('UPDATE claims SET user_id = ? WHERE user_id = ?').bind(userId, old),
      d.prepare('UPDATE sessions SET user_id = ? WHERE user_id = ?').bind(userId, old),
      d.prepare('UPDATE clips SET user_id = ? WHERE user_id = ?').bind(userId, old),
      d.prepare('UPDATE OR IGNORE x_handles SET user_id = ? WHERE user_id = ?').bind(userId, old),
      d.prepare('DELETE FROM x_handles WHERE user_id = ?').bind(old),
      d.prepare('DELETE FROM users WHERE id = ?').bind(old),
    ]);
  }
  await d.prepare('INSERT INTO identities (provider, provider_id, username, avatar, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (provider, provider_id) DO UPDATE SET username = excluded.username, avatar = excluded.avatar, user_id = excluded.user_id')
    .bind(provider, profile.id, profile.username, profile.avatar, userId, now).run();
  // Show the Kick name first, then Twitch, then Discord.
  const primary = await d.prepare("SELECT username, avatar FROM identities WHERE user_id = ? ORDER BY CASE provider WHEN 'kick' THEN 0 WHEN 'twitch' THEN 1 ELSE 2 END, created_at LIMIT 1").bind(userId).first();
  await d.prepare('UPDATE users SET display = ?, avatar = ? WHERE id = ?').bind(primary.username, primary.avatar, userId).run();

  const sid = randomId(32);
  await d.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  await d.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(sid, userId, now + SESSION_DAYS * DAY).run();
  const res = back(request, st.link_user ? 'linked' : 'ok', st.back);
  res.headers.append('Set-Cookie', sessionCookie(request, sid, SESSION_DAYS * DAY / 1000));
  res.headers.append('Set-Cookie', `tz_o=; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure(request)}`);
  return res;
}

// ---------- points ----------
export const GAME_SOURCES = ['keno', 'poker'];
const GAME_IN = GAME_SOURCES.map((x) => `'${x}'`).join(', ');

// Balance = every point this month (what you can bet with). Board points follow the fair rules below.
export async function monthPoints(env, userId, now = new Date()) {
  const d = await db(env);
  const m = monthWindow(now);
  const row = await d.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM points WHERE user_id = ? AND created_at >= ? AND created_at < ?').bind(userId, m.start.getTime(), m.end.getTime()).first();
  return row ? Number(row.total) : 0;
}

export function boardScore(earned, games) {
  const cap = Math.max(0, Math.floor(earned * POINTS.board.gamesCapPct / 100));
  const counted = games < 0 ? games : Math.min(games, cap);
  return { earned, games, cap, counted, score: earned + counted, balance: earned + games, eligible: earned >= POINTS.board.prizeMinEarned, need: Math.max(0, POINTS.board.prizeMinEarned - earned) };
}

export async function monthStats(env, userId, now = new Date()) {
  const d = await db(env);
  const m = monthWindow(now);
  const r = await d.prepare(`SELECT COALESCE(SUM(CASE WHEN source IN (${GAME_IN}) THEN 0 ELSE amount END), 0) AS earned, COALESCE(SUM(CASE WHEN source IN (${GAME_IN}) THEN amount ELSE 0 END), 0) AS games FROM points WHERE user_id = ? AND created_at >= ? AND created_at < ?`).bind(userId, m.start.getTime(), m.end.getTime()).first();
  return boardScore(Number(r ? r.earned : 0), Number(r ? r.games : 0));
}

// Everyone with board points this month, prize-eligible players first, then by board points.
export async function monthBoard(env, limit = 10, now = new Date()) {
  const d = await db(env);
  const m = monthWindow(now);
  // The host's own account (POINTS.admins) never shows on the board, so testing can't take a prize spot.
  const marks = POINTS.admins.map(() => '?').join(', ');
  const rows = (await d.prepare(`SELECT u.id, u.display AS name, SUM(CASE WHEN p.source IN (${GAME_IN}) THEN 0 ELSE p.amount END) AS earned, SUM(CASE WHEN p.source IN (${GAME_IN}) THEN p.amount ELSE 0 END) AS games, MIN(p.created_at) AS first FROM points p JOIN users u ON u.id = p.user_id WHERE p.created_at >= ? AND p.created_at < ? AND u.id NOT IN (SELECT user_id FROM identities WHERE provider IN ('kick', 'twitch') AND LOWER(username) IN (${marks})) GROUP BY u.id`)
    .bind(m.start.getTime(), m.end.getTime(), ...POINTS.admins).all()).results || [];
  return rows
    .map((r) => ({ id: r.id, name: r.name, first: Number(r.first), ...boardScore(Number(r.earned), Number(r.games)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => (b.eligible - a.eligible) || (b.score - a.score) || (a.first - b.first))
    .slice(0, limit)
    .map((r) => ({ id: r.id, name: r.name, points: r.score, earned: r.earned, eligible: r.eligible, need: r.need }));
}

// ---------- screenshot claims ----------
function hostOk(url, domains) {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\.|^m\.|^mobile\./, '');
    return domains.some((d) => h === d || h.endsWith('.' + d));
  } catch (e) { return false; }
}

export function opensLabel() {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', month: 'short', day: 'numeric' }).format(pointsStartAt());
}

export async function submitClaim(request, env, user) {
  if (!pointsOpen() && !user.admin) return json({ error: `TZBETZ points open ${opensLabel()} at 12:00 AM` }, 403);
  let form;
  try { form = await request.formData(); } catch (e) { return json({ error: 'Could not read the form' }, 400); }
  const task = POINTS.tasks.find((t) => t.id === String(form.get('task') || ''));
  if (!task) return json({ error: 'Pick what you did' }, 400);
  const postUrl = String(form.get('post_url') || '').trim().slice(0, 300);
  const handle = String(form.get('handle') || '').trim().replace(/^@+/, '').slice(0, 60);
  const file = form.get('image');
  if (!hostOk(postUrl, task.domains)) return json({ error: `Paste the link to the TZBETZ ${task.platform} post` }, 400);
  if (!handle) return json({ error: `Type your ${task.platform} username` }, 400);
  if (!file || typeof file === 'string' || !file.size) return json({ error: 'Add your screenshot' }, 400);
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return json({ error: 'The screenshot has to be a JPG, PNG or WebP picture' }, 400);
  if (file.size > POINTS.maxImageBytes) return json({ error: 'That picture is too big, try a smaller screenshot' }, 400);

  const d = await db(env);
  const now = Date.now();
  const dup = await d.prepare("SELECT id, status FROM claims WHERE user_id = ? AND task = ? AND post_url = ? AND status != 'rejected'").bind(user.id, task.id, postUrl).first();
  if (dup) return json({ error: dup.status === 'approved' ? 'You already got points for this one' : 'You already sent this one, it\'s waiting for review' }, 409);
  const today = await d.prepare('SELECT COUNT(*) AS n FROM claims WHERE user_id = ? AND created_at > ?').bind(user.id, now - DAY).first();
  if (today && today.n >= POINTS.maxClaimsPerDay) return json({ error: `That's the limit of ${POINTS.maxClaimsPerDay} screenshots for today, come back tomorrow` }, 429);
  const pending = await d.prepare("SELECT COUNT(*) AS n FROM claims WHERE user_id = ? AND status = 'pending'").bind(user.id).first();
  if (pending && pending.n >= POINTS.maxPending) return json({ error: 'You have a lot waiting for review already, hang tight' }, 429);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const r = await d.prepare("INSERT INTO claims (user_id, task, post_url, handle, image, image_type, status, points, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)")
    .bind(user.id, task.id, postUrl, handle, bytes, file.type, task.points, now).run();
  return json({ ok: true, id: r.meta && r.meta.last_row_id });
}

export async function myClaims(env, userId, limit = 20) {
  const d = await db(env);
  const rows = (await d.prepare('SELECT id, task, post_url, status, points, note, created_at FROM claims WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').bind(userId, limit).all()).results || [];
  return rows.map((r) => ({ ...r, label: (POINTS.tasks.find((t) => t.id === r.task) || {}).label || r.task }));
}

// ---------- approve page (admins only) ----------
export async function requireAdmin(request, env) {
  const me = await currentUser(request, env);
  if (!me) return { error: json({ error: 'Log in first' }, 401) };
  if (!me.admin) return { error: json({ error: 'Only tzbetz can open this page' }, 403) };
  return { me };
}

export async function listClaims(env, status = 'pending', limit = 50) {
  const d = await db(env);
  const st = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
  const order = st === 'pending' ? 'c.created_at ASC' : 'c.reviewed_at DESC';
  const rows = (await d.prepare(`SELECT c.id, c.user_id, c.task, c.post_url, c.handle, c.status, c.points, c.note, c.created_at, c.reviewed_at, u.display FROM claims c JOIN users u ON u.id = c.user_id WHERE c.status = ? ORDER BY ${order} LIMIT ?`).bind(st, limit).all()).results || [];
  const ids = [...new Set(rows.map((r) => r.user_id))];
  const idents = {};
  for (const uid of ids) idents[uid] = ((await d.prepare('SELECT provider, username FROM identities WHERE user_id = ?').bind(uid).all()).results || []);
  const counts = {};
  for (const r of ((await d.prepare('SELECT status, COUNT(*) AS n FROM claims GROUP BY status').all()).results || [])) counts[r.status] = Number(r.n);
  return {
    counts,
    claims: rows.map((r) => {
      const t = POINTS.tasks.find((x) => x.id === r.task) || {};
      return { ...r, label: t.label || r.task, platform: t.platform || '', identities: idents[r.user_id] || [] };
    }),
  };
}

export async function claimImage(env, id) {
  const d = await db(env);
  const r = await d.prepare('SELECT image, image_type FROM claims WHERE id = ?').bind(Number(id)).first();
  if (!r || !r.image) return null;
  return { bytes: r.image instanceof ArrayBuffer ? new Uint8Array(r.image) : new Uint8Array(r.image), type: r.image_type || 'image/jpeg' };
}

// Approving adds the points dated when the screenshot was sent, so they count in the month the viewer did the task.
export async function reviewClaim(env, id, action, note) {
  const d = await db(env);
  const claimId = Number(id);
  const now = Date.now();
  const cleanNote = String(note || '').trim().slice(0, 140) || null;
  if (action === 'approve') {
    await d.batch([
      d.prepare("INSERT INTO points (user_id, amount, source, note, ref, created_at) SELECT user_id, points, 'claim', task, 'claim:' || id, created_at FROM claims WHERE id = ? AND status = 'pending'").bind(claimId),
      d.prepare("UPDATE claims SET status = 'approved', reviewed_at = ?, note = ? WHERE id = ? AND status = 'pending'").bind(now, cleanNote, claimId),
    ]);
  } else if (action === 'reject') {
    await d.prepare("UPDATE claims SET status = 'rejected', reviewed_at = ?, note = ? WHERE id = ? AND status = 'pending'").bind(now, cleanNote, claimId).run();
  } else return json({ error: 'Unknown action' }, 400);
  const r = await d.prepare('SELECT id, status FROM claims WHERE id = ?').bind(claimId).first();
  if (!r) return json({ error: 'That screenshot no longer exists' }, 404);
  return json({ ok: true, id: r.id, status: r.status });
}

export async function findUsers(env, q) {
  const d = await db(env);
  const like = '%' + String(q || '').trim().toLowerCase().replace(/[%_]/g, '') + '%';
  if (like.length < 4) return [];
  const rows = (await d.prepare('SELECT DISTINCT u.id, u.display FROM users u LEFT JOIN identities i ON i.user_id = u.id WHERE LOWER(u.display) LIKE ? OR LOWER(i.username) LIKE ? ORDER BY u.display LIMIT 10').bind(like, like).all()).results || [];
  const out = [];
  for (const r of rows) out.push({ ...r, points: await monthPoints(env, r.id), identities: (await d.prepare('SELECT provider, username FROM identities WHERE user_id = ?').bind(r.id).all()).results || [] });
  return out;
}

export async function adjustPoints(env, userId, amount, note) {
  const n = Math.trunc(Number(amount));
  if (!n || Math.abs(n) > 100000) return json({ error: 'Type a number of points, like 100 or -50' }, 400);
  const d = await db(env);
  const u = await d.prepare('SELECT id, display FROM users WHERE id = ?').bind(String(userId)).first();
  if (!u) return json({ error: 'Pick a viewer from the list' }, 400);
  await d.prepare("INSERT INTO points (user_id, amount, source, note, created_at) VALUES (?, ?, 'manual', ?, ?)").bind(u.id, n, String(note || '').trim().slice(0, 140) || null, Date.now()).run();
  return json({ ok: true, display: u.display, points: await monthPoints(env, u.id) });
}
