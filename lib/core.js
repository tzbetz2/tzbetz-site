// Shared logic for the TZBETZ site: prizes, date windows, Roobet + Google Sheet data.
// Secrets (ROOBET_TOKEN etc.) come from Cloudflare Pages settings (env), never from this file.

export const CONFIG = {
  roobetPrizes: [900, 600, 400, 250, 180, 160, 120, 90, 70, 50, 40, 40, 40, 40, 20], // USD, monthly
  supporterPrizes: [150, 100, 75, 50, 40, 30, 20, 15, 10, 10], // CAD, monthly
  clipperPrizes: [20, 10, 7, 5, 5, 3], // USD, weekly
  rafflePrize: 100, // USD, weekly
  ticketEvery: 100, // 1 raffle ticket per $100 weighted wager
  clipBestOf: 3, // each clipper's best 3 clips count
  kickChannel: 'tzbetz',
  twitchChannel: 'tzbetz',
};

const DEFAULT_ROOBET_API_URL = 'https://roobetconnect.com/affiliate/v2/stats';
const DAY = 86400000;

// Monthly race runs on Vancouver time: the 1st at 12:00 AM to the next 1st at 12:00 AM (Pacific, DST handled).
export const RACE_TZ = 'America/Vancouver';

// Minutes the time zone is ahead of UTC at a given moment (Vancouver: -480 in winter, -420 in summer).
function tzOffsetMinutes(ts, tz) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts));
  const get = (type) => Number(parts.find((x) => x.type === type).value);
  return (Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(ts / 1000) * 1000) / 60000;
}

// The exact moment it is 12:00 AM on year/month(0-based)/day in the time zone.
function zonedMidnight(year, month, day, tz) {
  const guess = Date.UTC(year, month, day);
  let t = guess - tzOffsetMinutes(guess, tz) * 60000;
  const off2 = tzOffsetMinutes(t, tz);
  t = guess - off2 * 60000;
  return new Date(t);
}

export function monthWindow(now = new Date(), tz = RACE_TZ) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric' }).formatToParts(now);
  const y = Number(parts.find((x) => x.type === 'year').value);
  const m = Number(parts.find((x) => x.type === 'month').value) - 1;
  return { start: zonedMidnight(y, m, 1, tz), end: zonedMidnight(y, m + 1, 1, tz) };
}

// Weekly raffle runs on calendar weeks of the month, Vancouver time:
// week 1 = 1st-7th, week 2 = 8th-14th, week 3 = 15th-21st, week 4 = 22nd-28th (ends 12:00 AM on the 29th).
// From the 29th to the end of the month there is no raffle running (paused) until the next schedule starts.
export function weekWindow(now = new Date(), tz = RACE_TZ) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const get = (type) => Number(parts.find((x) => x.type === type).value);
  const y = get('year'), m = get('month') - 1, d = get('day');
  if (d > 28) return { start: zonedMidnight(y, m, 29, tz), end: zonedMidnight(y, m + 1, 1, tz), number: 0, paused: true };
  const k = Math.floor((d - 1) / 7);
  return { start: zonedMidnight(y, m, 1 + 7 * k, tz), end: zonedMidnight(y, m, 8 + 7 * k, tz), number: k + 1, paused: false };
}

// "Gambler123" -> "Ga•••3". Keeps players' full usernames off the public page.
export function mask(name) {
  const s = String(name || '').trim();
  if (!s) return '•••';
  if (s.length <= 3) return s[0] + '•••';
  return s.slice(0, 2) + '•••' + s.slice(-1);
}

// Small in-memory cache so a busy page doesn't hammer Roobet or Google.
const memo = new Map();
async function cached(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  memo.set(key, { at: Date.now(), value });
  return value;
}

// All players under the code for a date range, sorted by weighted wager (highest first).
export function getRoobetPlayers(env, start, end) {
  return cached(`roobet:${start.toISOString()}:${end.toISOString()}`, 120000, async () => {
    const token = env.ROOBET_TOKEN;
    const userId = env.ROOBET_USER_ID;
    const apiUrl = env.ROOBET_API_URL || DEFAULT_ROOBET_API_URL;
    if (!token || !userId) throw new Error('Roobet is not connected yet (ROOBET_TOKEN / ROOBET_USER_ID missing in Cloudflare settings)');
    const url = `${apiUrl}?userId=${encodeURIComponent(userId)}&startDate=${encodeURIComponent(start.toISOString())}&endDate=${encodeURIComponent(end.toISOString())}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Roobet answered ${res.status}`);
    const body = await res.json();
    const list = Array.isArray(body) ? body : (body.data || body.results || body.users || []);
    return list
      .map((p) => ({
        username: String(p.username ?? p.userName ?? p.name ?? ''),
        weighted: Number(p.weightedWagered ?? p.weighted_wagered ?? p.weighted ?? 0) || 0,
        wagered: Number(p.wagered ?? p.totalWagered ?? 0) || 0,
        rankImage: p.rankLevelImage || null,
      }))
      .filter((p) => p.username)
      .sort((a, b) => b.weighted - a.weighted || a.username.localeCompare(b.username));
  });
}

// ---- Google Sheet (shared as "Anyone with the link can view") ----

function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const header = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  return rows
    .filter((r) => r.some((v) => v.trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function getSheetTab(env, tab) {
  return cached(`sheet:${tab}`, 120000, async () => {
    const id = env.SHEET_ID;
    if (!id) throw new Error('Google Sheet is not connected yet (SHEET_ID missing in Cloudflare settings)');
    const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(tab)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Google Sheet tab "${tab}" answered ${res.status}`);
    return parseCSV(await res.text());
  });
}

const num = (v) => Number(String(v ?? '').replace(/[$,\s]/g, '')) || 0;

// Supporters tab: Username | Points
export function rankSupporters(rows) {
  return rows
    .map((r) => ({ name: r.username || r.name || '', points: num(r.points) }))
    .filter((r) => r.name)
    .sort((a, b) => b.points - a.points);
}

// Clips tab: X handle | Clip link | Views | Likes | Replies | Reposts  (one row per clip)
export function clipPoints(r) {
  return Math.floor(num(r.views) / 100) + num(r.likes) + 3 * num(r.replies) + 5 * num(r.reposts);
}
export function rankClippers(rows) {
  const byHandle = new Map();
  for (const r of rows) {
    const raw = (r['x handle'] || r.handle || '').trim();
    if (!raw) continue;
    const handle = raw.startsWith('@') ? raw : '@' + raw;
    const key = handle.toLowerCase();
    if (!byHandle.has(key)) byHandle.set(key, { handle, scores: [] });
    byHandle.get(key).scores.push(clipPoints(r));
  }
  return [...byHandle.values()]
    .map(({ handle, scores }) => ({
      name: handle,
      clips: scores.length,
      points: scores.sort((a, b) => b - a).slice(0, CONFIG.clipBestOf).reduce((s, v) => s + v, 0),
    }))
    .sort((a, b) => b.points - a.points);
}

// Winners tab: Month | Board | Username | Prize  -> rows for the month in the LAST filled row.
export function latestWinners(rows) {
  const filled = rows.filter((r) => r.month && r.username);
  if (!filled.length) return { label: '', rows: [] };
  const label = filled[filled.length - 1].month;
  return {
    label,
    rows: filled.filter((r) => r.month === label).map((r) => ({ board: r.board, name: mask(r.username), prize: r.prize })),
  };
}

// ---- Live status ----
export function getLive(env) {
  return cached('live', 60000, async () => {
    const out = { kick: false, twitch: false };
    try {
      const r = await fetch(`https://kick.com/api/v2/channels/${CONFIG.kickChannel}`, { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' } });
      if (r.ok) out.kick = Boolean((await r.json()).livestream);
    } catch (e) { /* Kick sometimes blocks servers; treat as offline */ }
    const id = env.TWITCH_CLIENT_ID, secret = env.TWITCH_CLIENT_SECRET;
    if (id && secret) {
      try {
        const t = await fetch(`https://id.twitch.tv/oauth2/token?client_id=${id}&client_secret=${secret}&grant_type=client_credentials`, { method: 'POST' });
        const { access_token } = await t.json();
        const s = await fetch(`https://api.twitch.tv/helix/streams?user_login=${CONFIG.twitchChannel}`, { headers: { 'Client-Id': id, Authorization: `Bearer ${access_token}` } });
        out.twitch = ((await s.json()).data || []).length > 0;
      } catch (e) { /* treat as offline */ }
    }
    return out;
  });
}
