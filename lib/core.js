// Shared logic for the TZBETZ site: prizes, date windows, Roobet + Google Sheet data.
// Secrets (ROOBET_TOKEN etc.) come from Cloudflare Pages settings (env), never from this file.

export const CONFIG = {
  roobetPrizes: [650, 400, 250, 130, 110, 95, 80, 65, 55, 45, 35, 30, 25, 20, 10], // USD per 2-week cycle ($2,000)
  // From this date the main Roobet leaderboard runs in 2-week cycles: 1st to 12:00 AM on the 16th, then the 16th to the start of next month (Vancouver time).
  biweeklyStart: [2027, 1, 1],
  // Monthly wager milestones. A player's weighted wager this month (same number the leaderboard uses) unlocks each tier.
  // prize = what shows on the card. vip = the big final tier. Change the numbers here and the site updates.
  milestones: [
    { at: 10000, prize: '$25' },
    { at: 25000, prize: '$50' },
    { at: 50000, prize: '$150' },
    { at: 100000, prize: '$500' },
    { at: 150000, prize: 'WE TALK', vip: true },
  ],
  supporterPrizes: [150, 100, 75, 50, 40, 30, 20, 15, 10, 10], // CAD, monthly
  clipperPrizes: [20, 10, 7, 5, 5, 3], // USD, weekly
  rafflePrize: 100, // USD, weekly
  ticketEvery: 100, // 1 raffle ticket per $100 weighted wager
  clipBestOf: 3, // each clipper's best 3 clips count
  // One-off rolling raffle weeks (no pause): 7-day weeks from this date until the end date, Vancouver time. After the end date the normal calendar weeks come back.
  rollingRaffle: { start: [2026, 12, 29], end: [2027, 2, 1], firstNumber: 5 },
  raffleEnd: [2027, 2, 1], // the raffle stops for good at this moment (12:00 AM Feb 1 = the last second of Jan 31); week 9 is still drawn after it
  firstDrawWeek: '2026-12-w3', // the draw page only does real draws from this raffle week on (earlier weeks were drawn before it existed)
  clipStart: [2026, 12, 21], // clipping submissions + the site's own clip board start at 12:00 AM on this date
  milestonesStart: [2027, 1, 1], // the Milestones tab shows to everyone from 12:00 AM Vancouver time on this date; before it only the host sees it
  pointsStart: [2027, 1, 1], // TZBETZ points open to everyone at 12:00 AM Vancouver time on this date (year, month, day)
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

// The moment TZBETZ points open to everyone (before it, only the host can test).
export function pointsStartAt(tz = RACE_TZ) {
  const [y, m, d] = CONFIG.pointsStart;
  return zonedMidnight(y, m - 1, d, tz);
}
export function pointsOpen(now = new Date()) { return now.getTime() >= pointsStartAt().getTime(); }
export function milestonesStartAt(tz = RACE_TZ) { const [y, m, d] = CONFIG.milestonesStart; return zonedMidnight(y, m - 1, d, tz); }
export function milestonesOpen(now = new Date()) { return now.getTime() >= milestonesStartAt().getTime(); }
export function clipStartAt(tz = RACE_TZ) { const [y, m, d] = CONFIG.clipStart; return zonedMidnight(y, m - 1, d, tz); }
export function clipsOpen(now = new Date()) { return now.getTime() >= clipStartAt().getTime(); }

// Main Roobet leaderboard window. Before biweeklyStart it is the whole month; after, cycle 1 = 1st..16th 12:00 AM, cycle 2 = 16th..1st of next month.
// Cycle 2 always ends at the start of next month, so February (28/29 days) needs no special case.
export function raceWindow(now = new Date(), tz = RACE_TZ) {
  const [by, bm, bd] = CONFIG.biweeklyStart;
  if (now.getTime() < zonedMidnight(by, bm - 1, bd, tz).getTime()) return { ...monthWindow(now, tz), cycle: 0 };
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const get = (type) => Number(parts.find((x) => x.type === type).value);
  const y = get('year'), m = get('month') - 1, d = get('day');
  return d <= 15
    ? { start: zonedMidnight(y, m, 1, tz), end: zonedMidnight(y, m, 16, tz), cycle: 1 }
    : { start: zonedMidnight(y, m, 16, tz), end: zonedMidnight(y, m + 1, 1, tz), cycle: 2 };
}
// The cycle just before the current one (the old monthly board if the current cycle is the very first).
export function prevRaceWindow(now = new Date(), tz = RACE_TZ) {
  const r = raceWindow(now, tz);
  return raceWindow(new Date(r.start.getTime() - 3600000), tz);
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "Jan 1 – 15", "Jan 16 – 31", or for an old monthly window "December 2026".
export function raceLabel(w, tz = RACE_TZ) {
  const f = (d) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d); const g = (t) => Number(p.find((x) => x.type === t).value); return [g('year'), g('month') - 1, g('day')]; };
  const [sy, sm, sd] = f(w.start), [, em, ed] = f(new Date(w.end.getTime() - 1000));
  if (w.cycle === 0) return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'long', year: 'numeric' }).format(new Date(w.start.getTime() + 43200000));
  return MON[sm] + ' ' + sd + ' – ' + (sm === em ? '' : MON[em] + ' ') + ed;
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
  const R = CONFIG.rollingRaffle;
  if (CONFIG.raffleEnd) {
    const E = CONFIG.raffleEnd, ee = zonedMidnight(E[0], E[1] - 1, E[2], tz);
    if (now.getTime() >= ee.getTime()) return { start: ee, end: new Date(ee.getTime() + 3650 * 86400000), number: 0, paused: true, ended: true };
  }
  if (R) {
    const rs = zonedMidnight(R.start[0], R.start[1] - 1, R.start[2], tz), re = zonedMidnight(R.end[0], R.end[1] - 1, R.end[2], tz);
    if (now.getTime() >= rs.getTime() && now.getTime() < re.getTime()) {
      for (let k = 0; k < 60; k++) {
        const end = zonedMidnight(R.start[0], R.start[1] - 1, R.start[2] + 7 * (k + 1), tz);
        if (now.getTime() < end.getTime()) return { start: zonedMidnight(R.start[0], R.start[1] - 1, R.start[2] + 7 * k, tz), end: end.getTime() > re.getTime() ? re : end, number: R.firstNumber + k, paused: false };
      }
    }
  }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const get = (type) => Number(parts.find((x) => x.type === type).value);
  const y = get('year'), m = get('month') - 1, d = get('day');
  if (d > 28) return { start: zonedMidnight(y, m, 29, tz), end: zonedMidnight(y, m + 1, 1, tz), number: 0, paused: true };
  const k = Math.floor((d - 1) / 7);
  return { start: zonedMidnight(y, m, 1 + 7 * k, tz), end: zonedMidnight(y, m, 8 + 7 * k, tz), number: k + 1, paused: false };
}

// Clipping weeks run Monday 12:00 AM to the next Monday 12:00 AM, Vancouver time. id = the Monday's date, e.g. "2027-01-04".
export function clipWeek(now = new Date(), tz = RACE_TZ) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(now);
  const get = (type) => parts.find((x) => x.type === type).value;
  const back = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[get('weekday')];
  const y = Number(get('year')), m = Number(get('month')) - 1, d = Number(get('day')) - back;
  const start = zonedMidnight(y, m, d, tz), end = zonedMidnight(y, m, d + 7, tz);
  const mid = new Date(Date.UTC(y, m, d));
  const id = mid.toISOString().slice(0, 10);
  const fmt = (t) => new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' }).format(t);
  return { id, start, end, label: `${fmt(start)} – ${fmt(new Date(end.getTime() - 1))}` };
}
export function clipWeekById(id, tz = RACE_TZ) {
  const [y, m, d] = String(id).split('-').map(Number);
  return clipWeek(new Date(zonedMidnight(y, m - 1, d, tz).getTime() + 12 * 3600000), tz);
}

// The raffle week that most recently finished (the one to draw). Skips the paused days at the end of a month.
export function lastEndedWeek(now = new Date(), tz = RACE_TZ) {
  const cur = weekWindow(now, tz);
  let prev = weekWindow(new Date(cur.start.getTime() - 1), tz);
  if (prev.paused) prev = weekWindow(new Date(prev.start.getTime() - 1), tz);
  return prev;
}

// "2026-12-w3" and "Week 3 · Dec 15–21" for a raffle week.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function weekInfo(w, tz = RACE_TZ) {
  const ymd = (t) => { const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(t)); const get = (type) => Number(parts.find((x) => x.type === type).value); return [get('year'), get('month'), get('day')]; };
  const [y, m, d] = ymd(w.start.getTime() + 3600000), [, m2, d2] = ymd(w.end.getTime() - 3600000);
  return { id: `${y}-${String(m).padStart(2, '0')}-w${w.number}`, label: `Week ${w.number} · ${MONTHS[m - 1]} ${d}–${m2 === m ? '' : MONTHS[m2 - 1] + ' '}${d2}` };
}

// Tickets per player for a week, in a fixed order (by username) so ticket numbers never shift.
export function ticketList(players) {
  return players
    .map((p) => ({ username: p.username, tickets: Math.floor(p.weighted / CONFIG.ticketEvery) }))
    .filter((p) => p.tickets > 0)
    .sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
}

// Fair pick: a random ticket number from 1..total using the platform's secure random generator.
export function pickTicket(list, exclude = []) {
  const skip = new Set(exclude.map((u) => u.toLowerCase()));
  const pool = list.filter((p) => !skip.has(p.username.toLowerCase()));
  const total = pool.reduce((s, p) => s + p.tickets, 0);
  if (!total) return null;
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / total) * total; // avoid bias
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  const n = (buf[0] % total) + 1;
  let run = 0;
  for (const p of pool) { run += p.tickets; if (n <= run) return { winner: p.username, ticket: n, total, playersInDraw: pool.length }; }
  return null;
}

// drand "quicknet": a public random number every 3 seconds, run by the League of Entropy (universities and companies).
// Nobody can know a round's number before its time, and anyone can check it later at api.drand.sh.
const DRAND = { chain: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971', genesis: 1692803367, period: 3 };

// The first drand round made strictly after a moment (so its number didn't exist yet when the week ended).
export function drandRoundAfter(date) {
  return Math.floor((date.getTime() / 1000 - DRAND.genesis) / DRAND.period) + 2;
}

export async function drandRandomness(round) {
  const res = await fetch(`https://api.drand.sh/${DRAND.chain}/public/${round}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('drand answered ' + res.status);
  const j = await res.json();
  if (!j || !/^[0-9a-f]{64}$/.test(j.randomness || '')) throw new Error('drand gave no randomness');
  return j.randomness;
}

// Same tickets + same drand number = same winner, every time, for everyone.
export function pickFromSeed(list, hex) {
  const total = list.reduce((s, p) => s + p.tickets, 0);
  if (!total) return null;
  const n = Number(BigInt('0x' + hex) % BigInt(total)) + 1;
  let run = 0;
  for (const p of list) { run += p.tickets; if (n <= run) return { winner: p.username, ticket: n, total, playersInDraw: list.length }; }
  return null;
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
