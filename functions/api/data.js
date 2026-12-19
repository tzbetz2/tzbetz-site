// GET /api/data  -> everything the page needs, with player names partly hidden. (Cloudflare Pages Function)
import { CONFIG, monthWindow, weekWindow, mask, getRoobetPlayers, getSheetTab, rankSupporters, rankClippers, latestWinners, getLive } from '../../lib/core.js';

export async function onRequestGet({ env }) {
  const now = new Date();
  const month = monthWindow(now);
  const week = weekWindow(now);
  const out = {
    updatedAt: now.toISOString(),
    month: { start: month.start.toISOString(), end: month.end.toISOString() },
    week: { start: week.start.toISOString(), end: week.end.toISOString(), number: week.number, paused: week.paused },
    prizes: { roobet: CONFIG.roobetPrizes, supporters: CONFIG.supporterPrizes, clippers: CONFIG.clipperPrizes, raffle: CONFIG.rafflePrize },
    clipFormUrl: env.CLIP_FORM_URL || '',
    roobet: null, raffle: null, supporters: null, clippers: null, winners: null, live: { kick: false, twitch: false },
    problems: [],
  };

  const [monthly, weekly, sup, clips, wins, live] = await Promise.allSettled([
    getRoobetPlayers(env, month.start, month.end),
    week.paused ? Promise.resolve(null) : getRoobetPlayers(env, week.start, week.end),
    getSheetTab(env, 'Supporters'),
    getSheetTab(env, 'Clips'),
    getSheetTab(env, 'Winners'),
    getLive(env),
  ]);

  if (monthly.status === 'fulfilled') {
    out.roobet = {
      players: monthly.value.length,
      top: monthly.value.slice(0, CONFIG.roobetPrizes.length).map((p) => ({ name: mask(p.username), weighted: p.weighted, wagered: p.wagered, rankImage: p.rankImage })),
    };
  } else out.problems.push(monthly.reason.message);

  if (week.paused) out.raffle = { paused: true, totalTickets: 0, players: 0 };
  else if (weekly.status === 'fulfilled') {
    const tickets = weekly.value.map((p) => Math.floor(p.weighted / CONFIG.ticketEvery)).filter((t) => t > 0);
    out.raffle = { totalTickets: tickets.reduce((s, t) => s + t, 0), players: tickets.length };
  } else if (monthly.status === 'fulfilled') out.problems.push(weekly.reason.message);

  if (sup.status === 'fulfilled') {
    out.supporters = rankSupporters(sup.value).slice(0, CONFIG.supporterPrizes.length).map((r) => ({ name: mask(r.name), points: r.points }));
  } else out.problems.push(sup.reason.message);

  if (clips.status === 'fulfilled') {
    out.clippers = rankClippers(clips.value).slice(0, CONFIG.clipperPrizes.length);
  } else if (sup.status === 'fulfilled') out.problems.push(clips.reason.message);

  if (wins.status === 'fulfilled') out.winners = latestWinners(wins.value);
  if (live.status === 'fulfilled') out.live = live.value;

  out.problems = [...new Set(out.problems)];
  return new Response(JSON.stringify(out), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60, s-maxage=120' },
  });
}
