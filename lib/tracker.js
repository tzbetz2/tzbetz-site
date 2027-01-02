// TZBETZ watch-time tracker. Every 5 minutes (the "tzbetz-timer" Cloudflare Worker calls /api/tick) it checks:
//  - Twitch: who is in tzbetz's chat (lurkers with chat open count).
//  - Kick: who sent a chat message recently (Kick only tells us about chatters). Messages arrive at /api/kick/webhook.
// Viewers who logged in on tzbetz.net with that Kick/Twitch account get watch points automatically.
import { CONFIG } from './core.js';
import { POINTS, db } from './accounts.js';

const TICK_MIN = 5;                 // each check counts as 5 minutes watched
const MIN_GAP = 280000;             // never count twice within ~5 minutes, whoever calls /api/tick
export const KICK_ACTIVE_MIN = 15;  // a Kick chat message keeps you counted as watching for 15 minutes
export const TWITCH_ACTIVE_MIN = 15; // same rule on Twitch (once the chat-reading permission is connected)
const SESSION_GAP = 30 * 60000;     // a restart within 30 minutes is the same stream (no double points)
const KEEP_DAYS = 40;

export async function getSetting(d, key) {
  const r = await d.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  try { return r ? JSON.parse(r.value) : null; } catch (e) { return null; }
}
export async function putSetting(d, key, value) {
  await d.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
}
const delSetting = (d, key) => d.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();

async function runChunks(d, stmts, size = 50) {
  let changes = 0;
  for (let i = 0; i < stmts.length; i += size) {
    const res = await d.batch(stmts.slice(i, i + size));
    res.forEach((x) => { changes += (x && x.meta && x.meta.changes) || 0; });
  }
  return changes;
}

// ---------- Twitch ----------
async function twitchToken(env, d, bot, force = false) {
  if (!force && bot.expires_at > Date.now() + 300000) return bot.access;
  const r = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: bot.refresh, client_id: env.TWITCH_CLIENT_ID, client_secret: env.TWITCH_CLIENT_SECRET }),
  });
  if (!r.ok) throw new Error('reconnect');
  const t = await r.json();
  bot.access = t.access_token; bot.refresh = t.refresh_token || bot.refresh; bot.expires_at = Date.now() + (Number(t.expires_in) || 3600) * 1000;
  await putSetting(d, 'twitch_bot', bot);
  return bot.access;
}
async function helix(env, d, bot, path) {
  const call = (tok) => fetch('https://api.twitch.tv/helix/' + path, { headers: { Authorization: 'Bearer ' + tok, 'Client-Id': env.TWITCH_CLIENT_ID } });
  let r = await call(await twitchToken(env, d, bot));
  if (r.status === 401) r = await call(await twitchToken(env, d, bot, true));
  if (r.status === 401 || r.status === 403) throw new Error('reconnect');
  if (!r.ok) throw new Error('Twitch ' + path.split('?')[0] + ' answered ' + r.status);
  return r.json();
}
async function twitchPresence(env, d) {
  const bot = await getSetting(d, 'twitch_bot');
  if (!bot) return { connected: false };
  try {
    const live = ((await helix(env, d, bot, 'streams?user_id=' + bot.broadcaster_id)).data || [])[0];
    // Chat rule: only viewers who typed in chat in the last 15 min count (like Kick). Needs the Twitch chat-reading permission;
    // until that is connected we fall back to counting everyone in chat, and the admin page says so.
    // The chat subscription is set up even while offline, so chat commands (like !slot) work before the stream starts.
    const rule = await ensureTwitchChatSub(env, d, bot).catch((e) => ({ ok: false, error: e.message }));
    if (!live) return { connected: true, login: bot.login, live: false, chatRule: Boolean(rule.ok), chatRuleNote: rule.ok ? '' : (rule.error || 'waiting') };
    if (rule.ok) {
      const rows = (await d.prepare('SELECT provider_id, username FROM twitch_seen WHERE last_msg >= ?').bind(Date.now() - TWITCH_ACTIVE_MIN * 60000).all()).results || [];
      return { connected: true, login: bot.login, live: true, chatRule: true, chatters: rows.map((r) => ({ id: r.provider_id, name: r.username || '' })) };
    }
    const chatters = [];
    let cursor = '';
    for (let i = 0; i < 25; i++) {
      const j = await helix(env, d, bot, `chat/chatters?broadcaster_id=${bot.broadcaster_id}&moderator_id=${bot.broadcaster_id}&first=1000${cursor ? '&after=' + encodeURIComponent(cursor) : ''}`);
      chatters.push(...(j.data || []).map((c) => ({ id: String(c.user_id), name: String(c.user_login || '') })));
      cursor = j.pagination && j.pagination.cursor;
      if (!cursor) break;
    }
    return { connected: true, login: bot.login, live: true, chatRule: false, chatRuleNote: rule.error || 'waiting', chatters };
  } catch (e) {
    return { connected: true, login: bot.login, error: e.message === 'reconnect' ? 'Twitch disconnected the tracker. Click Reconnect Twitch.' : e.message };
  }
}

// ---------- Kick ----------
// The site's own Kick app key (client credentials), so tzbetz doesn't have to log in again.
export async function kickAppToken(env, d, force = false) {
  const cur = await getSetting(d, 'kick_app');
  if (!force && cur && cur.expires_at > Date.now() + 300000) return cur.access;
  const r = await fetch('https://id.kick.com/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.KICK_CLIENT_ID, client_secret: env.KICK_CLIENT_SECRET }),
  });
  if (!r.ok) throw new Error('Kick app key answered ' + r.status);
  const t = await r.json();
  await putSetting(d, 'kick_app', { access: t.access_token, expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000 });
  return t.access_token;
}
export async function kickApi(env, d, path, opts = {}) {
  const call = async (force) => fetch('https://api.kick.com/public/v1/' + path, { ...opts, headers: { Authorization: 'Bearer ' + await kickAppToken(env, d, force), Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
  let r = await call(false);
  if (r.status === 401) r = await call(true);
  if (!r.ok) throw new Error('Kick ' + path.split('?')[0] + ' answered ' + r.status);
  return r.json();
}
export async function kickChannel(env, d) {
  const j = await kickApi(env, d, 'channels?slug=' + encodeURIComponent(CONFIG.kickChannel));
  const c = (j.data || [])[0];
  if (!c) throw new Error('Kick channel not found');
  return c;
}
async function kickPresence(env, d, now) {
  const sub = await getSetting(d, 'kick_sub');
  if (!sub) return { connected: false };
  try {
    const c = await kickChannel(env, d);
    if (!c.stream || !c.stream.is_live) return { connected: true, live: false };
    const rows = (await d.prepare('SELECT provider_id, username FROM kick_seen WHERE last_msg >= ?').bind(now - KICK_ACTIVE_MIN * 60000).all()).results || [];
    return { connected: true, live: true, chatters: rows.map((r) => ({ id: r.provider_id, name: r.username || '' })) };
  } catch (e) {
    return { connected: true, error: e.message };
  }
}

// ---------- Twitch chat rule (EventSub webhook: Twitch tells us about each chat message) ----------
const ES_CALLBACK = 'https://tzbetz.net/api/twitch/webhook';
async function twitchAppToken(env) {
  const r = await fetch('https://id.twitch.tv/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.TWITCH_CLIENT_ID, client_secret: env.TWITCH_CLIENT_SECRET }) });
  if (!r.ok) throw new Error('Twitch app key answered ' + r.status);
  return (await r.json()).access_token;
}
async function esSecret(d) {
  let s = await getSetting(d, 'twitch_es_secret');
  if (!s) { s = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join(''); await putSetting(d, 'twitch_es_secret', s); }
  return s;
}
// Makes sure Twitch is sending us chat messages. Returns { ok } only when the subscription is enabled.
export async function ensureTwitchChatSub(env, d, bot) {
  const cur = (await getSetting(d, 'twitch_es')) || {};
  if (cur.ok && Date.now() - cur.at < 10 * 60000) return { ok: true };
  const tok = await twitchAppToken(env);
  const H = { Authorization: 'Bearer ' + tok, 'Client-Id': env.TWITCH_CLIENT_ID };
  const lr = await fetch('https://api.twitch.tv/helix/eventsub/subscriptions?type=channel.chat.message', { headers: H });
  if (!lr.ok) throw new Error('Twitch subscriptions answered ' + lr.status);
  const mine = ((await lr.json()).data || []).filter((s) => s.transport && s.transport.callback === ES_CALLBACK && String(s.condition && s.condition.broadcaster_user_id) === String(bot.broadcaster_id));
  if (mine.some((s) => s.status === 'enabled')) { await putSetting(d, 'twitch_es', { ok: true, at: Date.now() }); return { ok: true }; }
  if (mine.some((s) => s.status === 'webhook_callback_verification_pending')) return { ok: false, error: 'waiting for Twitch to confirm' };
  for (const s of mine) await fetch('https://api.twitch.tv/helix/eventsub/subscriptions?id=' + encodeURIComponent(s.id), { method: 'DELETE', headers: H }); // stale or failed: start clean
  const cr = await fetch('https://api.twitch.tv/helix/eventsub/subscriptions', {
    method: 'POST', headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'channel.chat.message', version: '1', condition: { broadcaster_user_id: String(bot.broadcaster_id), user_id: String(bot.broadcaster_id) }, transport: { method: 'webhook', callback: ES_CALLBACK, secret: await esSecret(d) } }),
  });
  await putSetting(d, 'twitch_es', { ok: false, at: Date.now() });
  if (cr.status === 403) return { ok: false, error: 'Click Reconnect Twitch once to allow reading chat' };
  if (!cr.ok && cr.status !== 409) return { ok: false, error: 'Twitch subscribe answered ' + cr.status };
  return { ok: false, error: 'waiting for Twitch to confirm' };
}
export async function twitchChatSeen(env, chatter, at) {
  const d = await db(env);
  await d.prepare('INSERT INTO twitch_seen (provider_id, username, last_msg) VALUES (?, ?, ?) ON CONFLICT (provider_id) DO UPDATE SET username = excluded.username, last_msg = excluded.last_msg WHERE twitch_seen.last_msg < excluded.last_msg')
    .bind(String(chatter.id), String(chatter.name || ''), at).run();
}
// Twitch signs every webhook call: HMAC-SHA256 over "messageId + timestamp + body" with our secret.
export async function verifyTwitch(env, headers, body) {
  const id = headers.get('Twitch-Eventsub-Message-Id'), ts = headers.get('Twitch-Eventsub-Message-Timestamp'), sig = headers.get('Twitch-Eventsub-Message-Signature');
  if (!id || !ts || !sig) return false;
  const t = Date.parse(ts);
  if (Number.isNaN(t) || Math.abs(Date.now() - t) > 10 * 60000) return false; // too old: could be a replay
  const d = await db(env);
  const secret = await getSetting(d, 'twitch_es_secret');
  if (!secret) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(id + ts + body)));
  const want = 'sha256=' + Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  if (want.length !== sig.length) return false;
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

// Called by /api/kick/webhook for each chat message (after the signature check).
export async function kickChatSeen(env, sender, at) {
  const d = await db(env);
  await d.prepare('INSERT INTO kick_seen (provider_id, username, last_msg) VALUES (?, ?, ?) ON CONFLICT (provider_id) DO UPDATE SET username = excluded.username, last_msg = excluded.last_msg WHERE kick_seen.last_msg < excluded.last_msg - 60000')
    .bind(String(sender.user_id), String(sender.username || ''), at).run();
}

// ---------- points ----------
// Tiers add up: 30 min = 75, 90 min = 150 in total (+75 more at 90). Watching on both Kick and Twitch: the longer one counts.
async function award(d, sessionId, now) {
  const rows = (await d.prepare('SELECT i.user_id, MAX(w.ticks) AS ticks FROM watch w JOIN identities i ON i.provider = w.provider AND i.provider_id = w.provider_id WHERE w.stream_id = ? GROUP BY i.user_id').bind(sessionId).all()).results || [];
  const tiers = [...POINTS.watch].sort((a, b) => a.minutes - b.minutes);
  const stmts = [];
  for (const r of rows) {
    const mins = Number(r.ticks) * TICK_MIN;
    let prev = 0;
    for (const t of tiers) {
      if (mins >= t.minutes) {
        const ref = `watch:${sessionId}:${t.minutes}:${r.user_id}`;
        stmts.push(d.prepare("INSERT INTO points (user_id, amount, source, note, ref, created_at) SELECT ?, ?, 'watch', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM points WHERE ref = ?)")
          .bind(r.user_id, t.points - prev, `Watched ${t.minutes} min`, ref, now, ref));
      }
      prev = t.points;
    }
  }
  return runChunks(d, stmts);
}

async function count(d, sessionId, provider, chatters, now) {
  await runChunks(d, chatters.map((c) => d.prepare('INSERT INTO watch (stream_id, provider, provider_id, username, ticks, first_tick, last_tick) VALUES (?, ?, ?, ?, 1, ?, ?) ON CONFLICT (stream_id, provider, provider_id) DO UPDATE SET ticks = watch.ticks + 1, username = excluded.username, last_tick = excluded.last_tick')
    .bind(sessionId, provider, c.id, c.name, now, now)));
  const r = await d.prepare('SELECT COUNT(*) AS n FROM watch w JOIN identities i ON i.provider = w.provider AND i.provider_id = w.provider_id WHERE w.stream_id = ? AND w.provider = ? AND w.last_tick = ?').bind(sessionId, provider, now).first();
  return r ? Number(r.n) : 0;
}

export async function tick(env) {
  const d = await db(env);
  const now = Date.now();
  const gate = await d.prepare("INSERT INTO settings (key, value) VALUES ('tick_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(settings.value AS INTEGER) < ?")
    .bind(String(now), now - MIN_GAP).run();
  if (!(gate.meta && gate.meta.changes)) return { ok: true, skipped: true, status: await getSetting(d, 'tracker_status') };

  const [tw, kk] = await Promise.all([twitchPresence(env, d), kickPresence(env, d, now)]);
  const status = { at: now, twitch: { ...tw }, kick: { ...kk } };
  delete status.twitch.chatters; delete status.kick.chatters;

  if (tw.live || kk.live) {
    // One "stream" covers Kick + Twitch together while either is live.
    let session = await getSetting(d, 'session');
    if (!session || now - session.last_live > SESSION_GAP) session = { id: 's' + now, started: now };
    session.last_live = now;
    await putSetting(d, 'session', session);
    if (tw.live) { status.twitch.chatters = tw.chatters.length; status.twitch.linked = await count(d, session.id, 'twitch', tw.chatters, now); }
    if (kk.live) { status.kick.chatters = kk.chatters.length; status.kick.linked = await count(d, session.id, 'kick', kk.chatters, now); }
    status.newAwards = await award(d, session.id, now);
    await putSetting(d, 'live_stream', { session: session.id, at: now });
  } else {
    await delSetting(d, 'live_stream');
  }
  await putSetting(d, 'tracker_status', status);
  if (Math.random() < 0.02) {
    await d.prepare('DELETE FROM watch WHERE last_tick < ?').bind(now - KEEP_DAYS * 86400000).run();
    await d.prepare('DELETE FROM kick_seen WHERE last_msg < ?').bind(now - 2 * 86400000).run();
    await d.prepare('DELETE FROM twitch_seen WHERE last_msg < ?').bind(now - 2 * 86400000).run();
  }
  return { ok: true, skipped: false, status };
}

// What a logged-in viewer sees: minutes counted in the live stream right now.
export async function watchingNow(env, userId) {
  const d = await db(env);
  const live = await getSetting(d, 'live_stream');
  const st = await getSetting(d, 'tracker_status');
  const on = { twitch: Boolean(st && st.twitch && st.twitch.connected), kick: Boolean(st && st.kick && st.kick.connected), twitchChat: Boolean(st && st.twitch && st.twitch.chatRule) };
  if (!live || !live.session || Date.now() - live.at > 11 * 60000) return { tracker: on.twitch || on.kick, on, live: false };
  const r = await d.prepare('SELECT MAX(w.ticks) AS t FROM watch w JOIN identities i ON i.provider = w.provider AND i.provider_id = w.provider_id WHERE w.stream_id = ? AND i.user_id = ?').bind(live.session, userId).first();
  return { tracker: on.twitch || on.kick, on, live: true, minutes: (r && r.t ? Number(r.t) : 0) * TICK_MIN };
}
export async function trackerOn(env) {
  try {
    const st = await getSetting(await db(env), 'tracker_status');
    const on = { twitch: Boolean(st && st.twitch && st.twitch.connected), kick: Boolean(st && st.kick && st.kick.connected), twitchChat: Boolean(st && st.twitch && st.twitch.chatRule) };
    return { tracker: on.twitch || on.kick, on, live: false };
  } catch (e) { return { tracker: false, on: {}, live: false }; }
}

// ---------- Kick webhook signature (RSA PKCS#1 v1.5 + SHA-256 over "messageId.timestamp.body") ----------
async function kickPublicKey(env, d, force) {
  const cached = force ? null : await getSetting(d, 'kick_pubkey');
  if (cached && cached.at > Date.now() - 86400000) return cached.pem;
  let r = await fetch('https://api.kick.com/public/v1/public-key', { headers: { Accept: 'application/json' } });
  if (r.status === 401) r = await fetch('https://api.kick.com/public/v1/public-key', { headers: { Accept: 'application/json', Authorization: 'Bearer ' + await kickAppToken(env, d) } });
  if (!r.ok) throw new Error('Kick public key ' + r.status);
  const j = await r.json();
  const pem = (j.data && j.data.public_key) || j.public_key;
  if (!pem) throw new Error('No Kick public key');
  await putSetting(d, 'kick_pubkey', { pem, at: Date.now() });
  return pem;
}
async function verifyWith(pem, signed, sigB64) {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const sig = Uint8Array.from(atob(sigB64), (c) => c.charCodeAt(0));
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(signed));
}
export async function verifyKick(env, headers, body) {
  const id = headers.get('Kick-Event-Message-Id'), ts = headers.get('Kick-Event-Message-Timestamp'), sig = headers.get('Kick-Event-Signature');
  if (!id || !ts || !sig) return false;
  const t = Date.parse(ts);
  if (!Number.isNaN(t) && Math.abs(Date.now() - t) > 10 * 60000) return false; // too old: could be a replay
  const d = await db(env);
  const signed = `${id}.${ts}.${body}`;
  try {
    if (await verifyWith(await kickPublicKey(env, d, false), signed, sig)) return true;
    return await verifyWith(await kickPublicKey(env, d, true), signed, sig); // Kick may have rotated its key
  } catch (e) { return false; }
}
