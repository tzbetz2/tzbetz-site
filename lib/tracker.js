// TZBETZ watch-time tracker. Every 5 minutes (a Cloudflare timer calls /api/tick) it asks Twitch who is in tzbetz's chat
// while the stream is live. Viewers who logged in on tzbetz.net with that Twitch account get watch points automatically.
import { POINTS, db } from './accounts.js';

const TICK_MIN = 5;               // each check counts as 5 minutes watched
const MIN_GAP = 280000;           // never count twice within ~5 minutes, whoever calls /api/tick
const KEEP_DAYS = 40;

export async function getSetting(d, key) {
  const r = await d.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  try { return r ? JSON.parse(r.value) : null; } catch (e) { return null; }
}
export async function putSetting(d, key, value) {
  await d.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
}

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

async function runChunks(d, stmts, size = 50) {
  let changes = 0;
  for (let i = 0; i < stmts.length; i += size) {
    const res = await d.batch(stmts.slice(i, i + size));
    res.forEach((x) => { changes += (x && x.meta && x.meta.changes) || 0; });
  }
  return changes;
}

// Give watch points for one stream. Tiers add up: 30 min = 75, 90 min = 150 in total (so +75 more at 90).
async function award(d, streamId, now) {
  const rows = (await d.prepare('SELECT i.user_id, MAX(w.ticks) AS ticks FROM watch w JOIN identities i ON i.provider = w.provider AND i.provider_id = w.provider_id WHERE w.stream_id = ? GROUP BY i.user_id').bind(streamId).all()).results || [];
  const tiers = [...POINTS.watch].sort((a, b) => a.minutes - b.minutes);
  const stmts = [];
  for (const r of rows) {
    const mins = Number(r.ticks) * TICK_MIN;
    let prev = 0;
    for (const t of tiers) {
      if (mins >= t.minutes) {
        const ref = `watch:${streamId}:${t.minutes}:${r.user_id}`;
        stmts.push(d.prepare("INSERT INTO points (user_id, amount, source, note, ref, created_at) SELECT ?, ?, 'watch', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM points WHERE ref = ?)")
          .bind(r.user_id, t.points - prev, `Watched ${t.minutes} min`, ref, now, ref));
      }
      prev = t.points;
    }
  }
  return runChunks(d, stmts);
}

export async function tick(env) {
  const d = await db(env);
  const now = Date.now();
  const gate = await d.prepare("INSERT INTO settings (key, value) VALUES ('tick_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(settings.value AS INTEGER) < ?")
    .bind(String(now), now - MIN_GAP).run();
  if (!(gate.meta && gate.meta.changes)) return { ok: true, skipped: true, status: await getSetting(d, 'tracker_status') };

  const status = { at: now, twitch: { connected: false } };
  const bot = await getSetting(d, 'twitch_bot');
  if (bot) {
    try {
      const live = ((await helix(env, d, bot, 'streams?user_id=' + bot.broadcaster_id)).data || [])[0];
      if (!live) {
        status.twitch = { connected: true, login: bot.login, live: false };
        await d.prepare("DELETE FROM settings WHERE key = 'live_stream'").run();
      }
      else {
        const streamId = 'tw:' + live.id;
        const chatters = [];
        let cursor = '';
        for (let i = 0; i < 25; i++) {
          const j = await helix(env, d, bot, `chat/chatters?broadcaster_id=${bot.broadcaster_id}&moderator_id=${bot.broadcaster_id}&first=1000${cursor ? '&after=' + encodeURIComponent(cursor) : ''}`);
          chatters.push(...(j.data || []));
          cursor = j.pagination && j.pagination.cursor;
          if (!cursor) break;
        }
        await runChunks(d, chatters.map((c) => d.prepare("INSERT INTO watch (stream_id, provider, provider_id, username, ticks, first_tick, last_tick) VALUES (?, 'twitch', ?, ?, 1, ?, ?) ON CONFLICT (stream_id, provider, provider_id) DO UPDATE SET ticks = watch.ticks + 1, username = excluded.username, last_tick = excluded.last_tick")
          .bind(streamId, String(c.user_id), String(c.user_login || ''), now, now)));
        const linked = await d.prepare('SELECT COUNT(*) AS n FROM watch w JOIN identities i ON i.provider = w.provider AND i.provider_id = w.provider_id WHERE w.stream_id = ? AND w.last_tick = ?').bind(streamId, now).first();
        const given = await award(d, streamId, now);
        status.twitch = { connected: true, login: bot.login, live: true, stream: streamId, startedAt: live.started_at, chatters: chatters.length, linked: linked ? Number(linked.n) : 0, newAwards: given };
        await putSetting(d, 'live_stream', { twitch: streamId, at: now });
      }
    } catch (e) {
      status.twitch = { connected: true, login: bot.login, error: e.message === 'reconnect' ? 'Twitch disconnected the tracker. Click Connect Twitch again.' : e.message };
    }
  }
  await putSetting(d, 'tracker_status', status);
  if (Math.random() < 0.02) await d.prepare('DELETE FROM watch WHERE last_tick < ?').bind(now - KEEP_DAYS * 86400000).run();
  return { ok: true, skipped: false, status };
}

// What a logged-in viewer sees: minutes counted in the live stream right now.
export async function watchingNow(env, userId) {
  const d = await db(env);
  const live = await getSetting(d, 'live_stream');
  const st = await getSetting(d, 'tracker_status');
  const on = Boolean(st && st.twitch && st.twitch.connected);
  if (!live || Date.now() - live.at > 11 * 60000) return { tracker: on, live: false };
  const r = await d.prepare('SELECT MAX(w.ticks) AS t FROM watch w JOIN identities i ON i.provider = w.provider AND i.provider_id = w.provider_id WHERE w.stream_id = ? AND i.user_id = ?').bind(live.twitch, userId).first();
  return { tracker: on, live: true, minutes: (r && r.t ? Number(r.t) : 0) * TICK_MIN };
}

export async function trackerOn(env) {
  try { const st = await getSetting(await db(env), 'tracker_status'); return Boolean(st && st.twitch && st.twitch.connected); } catch (e) { return false; }
}
