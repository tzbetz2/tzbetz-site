// Stream games: viewers type "!slot Gates of Olympus" in Kick or Twitch chat and the host collects the list.
// The chat webhooks call sgChat() for every message; only messages that start with the command are stored.
import { db } from './accounts.js';

const DEFAULT = { command: '!slot', open: false, cooldown: 30 };
const MAX_ENTRIES = 3000;

export async function sgConfig(d) {
  const r = await d.prepare("SELECT value FROM settings WHERE key = 'sg_cfg'").first();
  let c = {};
  try { c = r ? JSON.parse(r.value) : {}; } catch (e) { c = {}; }
  const cd = Number(c.cooldown);
  return { command: /^![a-z0-9_]{1,20}$/i.test(c.command || '') ? c.command : DEFAULT.command, open: c.open === true, cooldown: Number.isFinite(cd) && cd >= 0 && cd <= 3600 ? Math.floor(cd) : DEFAULT.cooldown };
}
export async function sgSetConfig(d, cfg) {
  await d.prepare("INSERT INTO settings (key, value) VALUES ('sg_cfg', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(cfg)).run();
}
export function cleanEntry(s) {
  return String(s || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

// platform: 'kick' | 'twitch'. Called for every chat message, so the cheap checks come first.
export async function sgChat(env, platform, user, text) {
  const t = String(text || '').trim();
  if (t[0] !== '!' || !user || user.id == null) return;
  const d = await db(env);
  const cfg = await sgConfig(d);
  if (!cfg.open) return;
  const c = cfg.command.toLowerCase(), low = t.toLowerCase();
  if (!low.startsWith(c) || (low.length > c.length && !/\s/.test(low[c.length]))) return;
  const entry = cleanEntry(t.slice(c.length));
  if (!entry) return;
  const n = await d.prepare('SELECT COUNT(*) AS n FROM sg_entries').first();
  const had = await d.prepare('SELECT at FROM sg_entries WHERE platform = ? AND provider_id = ?').bind(platform, String(user.id)).first();
  if (had && cfg.cooldown > 0 && Date.now() - Number(had.at) < cfg.cooldown * 1000) return; // this viewer entered too recently
  if (!had && n && Number(n.n) >= MAX_ENTRIES) return;
  await d.prepare('INSERT INTO sg_entries (platform, provider_id, username, entry, at, picked) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT (platform, provider_id) DO UPDATE SET username = excluded.username, entry = excluded.entry, at = excluded.at, picked = 0')
    .bind(platform, String(user.id), String(user.name || '').slice(0, 40), entry, Date.now()).run();
}
